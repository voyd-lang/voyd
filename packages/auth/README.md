# Authentication primitives for Voyd

Install `@voyd-lang/auth` alongside the application and import only the operations it needs. No account model, database, service process or route is installed. The [API guide](./API.md) covers grants, examples and migration.

```voyd
use pkg::auth::{ Error, password, platform }

pub fn check(candidate: String, stored: String): platform::Password -> Result<bool, Error>
  password::verify(candidate, stored)
```

Grant `auth.password.verify` to check an existing verifier or `auth.password` for the full password capability. Use `--grant` for a program or `--request-grant` in a web handler. Keep passwords and codes out of command-line arguments, logs, browser persistence and public views.

```voyd
use pkg::auth::{ session, web as browser }
use std::time::Duration

pub obj Subject { member_id: String, revision: String }
let sessions = browser::cookie(
  session::collection<Subject>("sessions"),
  name: "__Host-journal",
  ttl: Duration::from_secs(43200i64)
)
```

After validating the request and deciding admission, call `sessions.start(subject)?`. It stores only a lookup digest and expiring record, rotates the presented credential and stages the new cookie after commit. Use `sessions.current()?` to read a subject, `sessions.require()?` for protected operations and `sessions.end()` to revoke. Check current membership and permissions before acting. If you already have a repository, persist `session::issue(subject, ttl: duration)?.record` under the issued key and call `session::validate` on lookup. No storage grant is required for that API.
