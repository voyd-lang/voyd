use super::*;
use std::{sync::Barrier, thread};

fn both(test: impl Fn(&Provider)) {
    let dir = tempfile::tempdir().unwrap();
    let names = ["profiles".into(), "posts".into(), "posts\0".into()];
    let memory = Storage::memory("app", &names).unwrap();
    let lmdb = Storage::lmdb(dir.path(), "app", &names).unwrap();
    test(&memory.0);
    test(&lmdb.0);
}

fn put(name: &str, key: &str, value: &[u8]) -> Value {
    json!({"$variant":"Put", "collection":name, "key":key, "value":STANDARD.encode(value)})
}

fn get(db: &Provider, key: &str) -> Value {
    db.run("collection.get", &[json!("posts"), json!(key)])
        .unwrap()
}

fn commit(db: &Provider, changes: Vec<Value>) -> Outcome<Value> {
    db.run("collection.commit", &[Value::Array(changes)])
}

#[test]
fn narrow_grants_require_a_valid_store_and_exact_operations() {
    assert!(Storage::memory("", &[]).is_err());
    assert!(Storage::memory(&"x".repeat(33), &[]).is_err());
    assert!(Storage::memory("n", &["é".repeat(33)]).is_err());
    let db = Storage::memory("n", &[]).unwrap();
    let mut grants = Grants::default();
    assert!(db.install(&mut grants, "voyd.std.storage.unknown").is_err());
    db.install(&mut grants, "voyd.std.storage.collection.get")
        .unwrap();
    assert!(grants.has("voyd.std.storage.collection.get"));
    assert!(db.install_all(&mut grants).is_err());
    assert!(!grants.has("voyd.std.storage.collection.commit"));
    assert!(!grants.has("voyd.std.storage.persistent.get"));
}

#[test]
fn rejects_an_existing_private_database() {
    use heed::{CommitOrAbort, EnvOpenOptions, types::Bytes};
    let dir = tempfile::tempdir().unwrap();
    {
        // SAFETY: This test owns a new private directory and uses LMDB exclusively.
        let env = unsafe { EnvOpenOptions::new().max_dbs(1).open(dir.path()) }.unwrap();
        env.create_databases_and_commit(env.write_txn().unwrap(), |opener, txn| {
            opener
                .create_database::<Bytes, Bytes>(txn, Some("voyd_auth_v1"))
                .map(CommitOrAbort::<_, ()>::Commit)
        })
        .unwrap()
        .unwrap_commit();
    }
    let err = Storage::lmdb(dir.path(), "test", &[]).err().unwrap();
    assert!(err.to_string().contains("dedicated storage directory"));
}

#[test]
fn temporary_persistent_and_collection_keys_are_separate() {
    let dir = tempfile::tempdir().unwrap();
    let open = |ns| Storage::lmdb(dir.path(), ns, &["posts".into()]).unwrap().0;
    {
        let db = open("test");
        db.run("temporary.set", &[json!("a"), json!("draft")])
            .unwrap();
        db.run("persistent.set", &[json!("a"), json!("")]).unwrap();
        commit(&db, vec![put("posts", "a", &[0, 255])]).unwrap();
        assert_eq!(
            db.run("temporary.get", &[json!("a")]).unwrap()["value"],
            "draft"
        );
    }
    {
        let db = open("test\0");
        assert_eq!(get(&db, "a")["$variant"], "None");
        assert_eq!(
            db.run("persistent.get", &[json!("a")]).unwrap()["$variant"],
            "None"
        );
    }
    let db = open("test");
    assert_eq!(
        db.run("temporary.get", &[json!("a")]).unwrap()["$variant"],
        "None"
    );
    assert_eq!(
        db.run("persistent.get", &[json!("a")]).unwrap()["value"],
        ""
    );
    assert_eq!(get(&db, "a")["value"]["value"], "AP8=");
    for _ in 0..2 {
        db.run("persistent.remove", &[json!("a")]).unwrap();
    }
}

#[test]
fn checks_use_the_initial_snapshot_and_rollback_inserts() {
    both(|db| {
        let row = put("posts", "x", b"post");
        let mut insert = row.clone();
        insert["$variant"] = json!("Insert");
        let remove = json!({"$variant":"Remove","collection":"posts","key":"x"});
        commit(db, vec![insert.clone()]).unwrap();
        let initial = get(db, "x");
        let check = json!({"$variant":"CheckRevision","collection":"posts","key":"x",
            "revision":initial["value"]["revision"]});
        assert_eq!(
            commit(db, vec![put("profiles", "a", b"Drew"), insert.clone()]),
            Err(Failure::Conflict)
        );
        assert_eq!(
            db.run("collection.get", &[json!("profiles"), json!("a")])
                .unwrap()["$variant"],
            "None"
        );
        commit(db, vec![remove, insert, check.clone()]).unwrap();
        let replacement = get(db, "x");
        assert_eq!(replacement["value"]["value"], initial["value"]["value"]);
        assert_ne!(
            replacement["value"]["revision"],
            initial["value"]["revision"]
        );
        assert_eq!(commit(db, vec![row, check]), Err(Failure::Conflict));
        assert_eq!(get(db, "x"), replacement);
    });
}

#[test]
fn versioned_scan_supplies_the_original_revision_and_ordinary_cursor() {
    both(|db| {
        commit(db, vec![put("posts", "a", b"A"), put("posts", "b", b"B")]).unwrap();
        let query = json!({"limit":1, "reverse":false});
        let page = db
            .run(
                "collection.scan_versioned",
                &[json!("posts"), query.clone()],
            )
            .unwrap();
        assert_eq!(
            page["next"],
            db.scan("posts", &query, false).unwrap()["next"]
        );
        let row = &page["entries"][0];
        assert_eq!(row["revision"], get(db, "a")["value"]["revision"]);
        assert_eq!(row["value"], "QQ==");
        let check = json!({"$variant":"CheckRevision","collection":"posts","key":"a","revision":row["revision"]});
        commit(db, vec![check.clone(), put("posts", "a", b"winner")]).unwrap();
        let remove = json!({"$variant":"Remove","collection":"posts","key":"a"});
        assert_eq!(commit(db, vec![check, remove]), Err(Failure::Conflict));
        assert_eq!(get(db, "a")["value"]["value"], STANDARD.encode(b"winner"));
    });
}

#[test]
fn one_winner_when_two_threads_claim_a_handle() {
    both(|db| {
        let start = Barrier::new(2);
        let claim = || {
            let mut mutation = put("profiles", "handle", b"user");
            mutation["$variant"] = json!("Insert");
            start.wait();
            commit(db, vec![mutation])
        };
        thread::scope(|scope| {
            let other = scope.spawn(claim);
            let left = claim();
            let right = other.join().unwrap();
            assert!(matches!(
                (left, right),
                (Ok(_), Err(Failure::Conflict)) | (Err(Failure::Conflict), Ok(_))
            ));
        });
    });
}

#[test]
fn pages_intersect_limits_and_prefix_in_unsigned_utf8_order() {
    both(|db| {
        // U+E000 and U+10000 sort in the opposite order in UTF-16.
        let keys = ["a", "a\0", "a\u{e000}", "a\u{10000}", "b"];
        let mut changes = keys.map(|k| put("posts", k, k.as_bytes())).to_vec();
        changes.push(put("posts\0", "a", b"excluded"));
        commit(db, changes).unwrap();
        for reverse in [true, false] {
            let mut query =
                json!({"prefix":"a", "start":"a", "end":"b", "limit":1, "reverse":reverse});
            let mut order = keys[..4].to_vec();
            if reverse {
                order.reverse();
            }
            for (i, key) in order.iter().enumerate() {
                let page = db.scan("posts", &query, false).unwrap();
                assert_eq!(
                    page["entries"],
                    json!([{"key":key, "value":STANDARD.encode(key)}])
                );
                if i == order.len() - 1 {
                    assert!(page.get("next").is_none());
                } else {
                    query["after"] = page["next"].clone();
                    assert_eq!(
                        db.scan("profiles", &query, false),
                        Err(Failure::InvalidCursor)
                    );
                    let mut changed = query.clone();
                    changed["reverse"] = json!(!reverse);
                    assert_eq!(
                        db.scan("posts", &changed, false),
                        Err(Failure::InvalidCursor)
                    );
                }
            }
        }
        let mut query =
            json!({"start":"a\u{e000}", "end":"a\u{10000}", "limit":20, "reverse":true});
        let page = db.scan("posts", &query, false).unwrap();
        assert_eq!(page["entries"].as_array().unwrap().len(), 1);
        assert_eq!(page["entries"][0]["key"], keys[2]);
        query["prefix"] = json!("b");
        assert_eq!(
            db.scan("posts", &query, false).unwrap(),
            json!({"entries":[]})
        );
    });
}

#[test]
fn value_byte_limit_yields_a_continuation_even_below_the_row_limit() {
    both(|db| {
        // The second row would overflow the page. Request it separately.
        commit(
            db,
            vec![
                put("posts", "a", b"1"),
                put("posts", "b", &vec![0; MAX_VALUE]),
            ],
        )
        .unwrap();
        let mut query = json!({"limit":2, "reverse":false});
        let first = db.scan("posts", &query, false).unwrap();
        assert_eq!(first["entries"], json!([{"key":"a", "value":"MQ=="}]));
        query["after"] = first["next"].clone();
        let last = db.scan("posts", &query, false).unwrap();
        assert_eq!(last["entries"][0]["key"], "b");
        assert!(last.get("next").is_none());
    });
}

#[test]
fn rejects_forged_positions_and_unauthorized_or_oversized_batches() {
    both(|db| {
        let mut query = json!({"limit":50, "reverse":false, "prefix":"a", "after":"not-a-token"});
        assert_eq!(db.scan("posts", &query, false), Err(Failure::InvalidCursor));
        let foreign = json!([1, "app", "posts", "a", null, null, false, "b"]);
        query["after"] =
            json!(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(foreign.to_string()));
        assert_eq!(db.scan("posts", &query, false), Err(Failure::InvalidCursor));
        assert_eq!(db.scan("private", &query, false), Err(Failure::Denied));
        query["limit"] = json!(1001);
        assert_eq!(db.scan("posts", &query, false), Err(Failure::InvalidRange));
        let put_x = put("posts", "x", b"");
        assert_eq!(
            commit(db, vec![put_x.clone(), put("private", "x", b"")]),
            Err(Failure::Denied)
        );
        assert_eq!(commit(db, vec![put_x; 1001]), Err(Failure::LimitExceeded));
        assert_eq!(
            commit(db, vec![put("posts", &"é".repeat(193), b"")]),
            Err(Failure::InvalidKey)
        );
        assert_eq!(get(db, "x")["$variant"], "None");
    });
}
