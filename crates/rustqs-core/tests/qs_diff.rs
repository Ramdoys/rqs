//! Differential test: rustqs-core's tape vs. what qs itself computed per part.
//! Fixture: `node test/fixtures/gen-chains.mjs` (seeded, generated from node_modules/qs).

use rustqs_core::tape::*;
use rustqs_core::{Options, Parser, Status};
use serde_json::{Value, json};

fn num(v: &Value) -> Option<f64> {
    v.as_f64() // JSON null stands for JS Infinity here
}

/// The same normalisation the JS wrapper does (see the Options section of docs/TAPE.md).
fn options(n: &Value) -> Options {
    let b = |k: &str| n[k].as_bool().unwrap_or(false);
    let mut flags = 0;
    for (k, f) in [
        ("allowDots", OPT_ALLOW_DOTS),
        ("allowPrototypes", OPT_ALLOW_PROTOTYPES),
        ("plainObjects", OPT_PLAIN_OBJECTS),
        ("comma", OPT_COMMA),
        ("decodeDotInKeys", OPT_DECODE_DOT_IN_KEYS),
        ("ignoreQueryPrefix", OPT_IGNORE_QUERY_PREFIX),
        ("parseArrays", OPT_PARSE_ARRAYS),
        ("strictDepth", OPT_STRICT_DEPTH),
        ("throwOnLimitExceeded", OPT_THROW_ON_LIMIT),
        ("charsetSentinel", OPT_CHARSET_SENTINEL),
    ] {
        if b(k) {
            flags |= f;
        }
    }
    if n["charset"] == "iso-8859-1" {
        flags |= OPT_CHARSET_ISO;
    }
    let depth = match num(&n["depth"]) {
        None => UNLIMITED,
        Some(d) if d <= 0.0 => 0,
        Some(d) => d.ceil().min(UNLIMITED as f64) as u32,
    };
    let array_limit = match num(&n["arrayLimit"]) {
        None => UNLIMITED,
        Some(a) => a.ceil().clamp(0.0, (UNLIMITED - 1) as f64) as u32,
    };
    let throw = b("throwOnLimitExceeded");
    let (split_limit, throw_above) = match num(&n["parameterLimit"]) {
        None => (UNLIMITED, UNLIMITED),
        Some(l) => {
            let to_u32 = |x: f64| (x.trunc() as i64).rem_euclid(1 << 32) as u32;
            if throw { (to_u32(l + 1.0), l.floor() as u32) } else { (to_u32(l), UNLIMITED) }
        }
    };
    let d = n["delimiter"].as_str().unwrap().as_bytes();
    let mut delimiter = [0u8; 8];
    delimiter[..d.len()].copy_from_slice(d);
    Options { flags, depth, split_limit, throw_above, array_limit, delimiter_len: d.len() as u32, delimiter }
}

fn s(input: &[u8], scratch: &[u8], r: Ref) -> String {
    String::from_utf8(r.bytes(input, scratch).to_vec()).expect("tape string is valid UTF-8")
}

fn seg_json(input: &[u8], scratch: &[u8], r: Ref, array_limit: u32) -> Value {
    match r.kind() {
        KIND_MAYBE_INDEX => {
            // What the JS hydrator does: String(parseInt(n)) === n, then by arrayLimit.
            let n = s(input, scratch, r);
            let v: f64 = n.parse().unwrap();
            if format!("{v}") != n {
                json!({"k": "named", "n": n})
            } else if array_limit == UNLIMITED || v < array_limit as f64 {
                json!({"k": "index_str", "n": n})
            } else {
                json!({"k": "overflow", "n": n})
            }
        }
        KIND_NAMED => json!({"k": "named", "n": s(input, scratch, r)}),
        KIND_PUSH => json!({"k": "push"}),
        KIND_INDEX => json!({"k": "index", "i": r.w0}),
        KIND_INDEX_STR => json!({"k": "index_str", "n": s(input, scratch, r)}),
        KIND_OVERFLOW => json!({"k": "overflow", "n": s(input, scratch, r)}),
        KIND_ZERO => json!({"k": "zero"}),
        KIND_PROTO => json!({"k": "proto"}),
        k => panic!("bad kind {k}"),
    }
}

/// Render the tape in the fixture's shape.
fn render(input: &[u8], p: &Parser, status: Status, o: &Options) -> Value {
    let emit_dead = o.flags & OPT_THROW_ON_LIMIT != 0;
    if status == Status::ParameterLimitExceeded {
        return json!({"error": "param"});
    }
    assert_eq!(status, Status::Ok);
    let (t, sc) = (&p.tape[..], &p.scratch[..]);
    assert_eq!(t[H_MAGIC], MAGIC);
    assert_eq!(t[H_TAPE_LEN] as usize, t.len());
    let pairs: Vec<Value> = pairs(t)
        .map(|pr| {
            let dead = pr.has(PF_DEAD);
            assert!(emit_dead || !dead);
            let vals = if pr.has(PF_NO_VALUE) {
                assert_eq!(pr.values().len(), 0);
                Value::Null
            } else if dead {
                json!(pr.values().len()) // dead values are raw: compare count only
            } else {
                json!(pr.values().map(|r| s(input, sc, r)).collect::<Vec<_>>())
            };
            let mut rec = json!({
                "key": s(input, sc, pr.key),
                "vals": vals,
                "dead": dead,
                "depthExceeded": pr.has(PF_DEPTH_EXCEEDED),
            });
            if !dead {
                rec["chain"] = json!(pr.segments().map(|r| seg_json(input, sc, r, o.array_limit)).collect::<Vec<_>>());
            }
            rec
        })
        .collect();
    json!({"iso": t[H_FLAGS] & HF_CHARSET_ISO != 0, "pairs": pairs})
}

/// Reduce a fixture case to the same shape.
fn expected(c: &Value, emit_dead: bool) -> Value {
    if c.get("error").is_some() {
        return json!({"error": "param"});
    }
    let pairs: Vec<Value> = c["pairs"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| emit_dead || !p["dead"].as_bool().unwrap())
        .map(|p| {
            let mut p = p.clone();
            if p["dead"].as_bool().unwrap() && !p["vals"].is_null() {
                p["vals"] = json!(p["vals"].as_array().unwrap().len());
            }
            p
        })
        .collect();
    json!({"iso": c["iso"], "pairs": pairs})
}

#[test]
fn matches_qs() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/qs-chains.json");
    let raw = std::fs::read_to_string(path)
        .unwrap_or_else(|_| panic!("{path} is missing. Generate it with `npm run test:fixtures` (needs `npm install`)."));
    let fx: Value = serde_json::from_str(&raw).unwrap();
    let mut parser = Parser::new();
    let mut failures = Vec::new();
    let cases = fx["cases"].as_array().unwrap();

    for c in cases {
        let input = c["str"].as_str().unwrap().as_bytes();
        let o = options(&c["norm"]);
        let emit_dead = o.flags & OPT_THROW_ON_LIMIT != 0;
        let status = parser.parse(input, &o);
        let mut got = render(input, &parser, status, &o);
        let want = expected(c, emit_dead);
        if want.get("error").is_none() && want["iso"].is_null() {
            got["iso"] = Value::Null; // no pairs decoded: qs never revealed its charset
        }
        if got != want {
            failures.push(format!(
                "input {:?}\nopts  {}\nwant  {}\ngot   {}\n",
                c["str"].as_str().unwrap(),
                c["norm"],
                want,
                got
            ));
        }
    }

    if !failures.is_empty() {
        for f in failures.iter().take(8) {
            eprintln!("{f}");
        }
        panic!("{} / {} cases differ from qs {}", failures.len(), cases.len(), fx["qs"]);
    }
    eprintln!("{} cases match qs {}", cases.len(), fx["qs"]);
}
