//! GitHub through the `gh` CLI, for the web app's GitHub plugin: the branch's pull request and its checks,
//! and the pull requests and issues waiting for you. Lookups never wait for the network.

use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const PR_TTL: Duration = Duration::from_secs(60);
/// A PR with checks still running is asked again sooner, so their end shows quickly.
const RUNNING_TTL: Duration = Duration::from_secs(20);
const INBOX_TTL: Duration = Duration::from_secs(120);

/// The code host of a remote URL, and the repo as owner/name when it is GitHub.
pub fn forge(url: &str) -> (&'static str, Option<String>) {
    let rest = url.trim_end_matches('/').trim_end_matches(".git");
    let Some(i) = rest.find("github.com") else { return ("gitlab", None) };
    let path = rest[i + "github.com".len()..].trim_start_matches([':', '/']);
    let slug = (path.split('/').count() == 2).then(|| path.to_string());
    ("github", slug)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Check {
    pub name: String,
    /// In GitLab's words, as the web app's pipeline marks use: success, failed, running, pending, skipped, canceled.
    pub status: String,
    pub url: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Pr {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub state: String,
    pub draft: bool,
    pub author: String,
    pub review: Option<String>,
    pub mergeable: Option<String>,
    pub comments: usize,
    pub checks: Vec<Check>,
}

impl Pr {
    /// The checks as one status: any failure, else anything running, else success.
    pub fn status(&self) -> Option<&'static str> {
        let has = |s: &str| self.checks.iter().any(|c| c.status == s);
        if self.checks.is_empty() {
            None
        } else if has("failed") {
            Some("failed")
        } else if has("running") {
            Some("running")
        } else if has("pending") {
            Some("pending")
        } else {
            Some("success")
        }
    }

    pub fn json(&self) -> Value {
        json!({
            "number": self.number, "title": self.title, "url": self.url, "state": self.state.to_lowercase(), "draft": self.draft,
            "author": self.author, "review": self.review, "mergeable": self.mergeable, "comments": self.comments,
            "status": self.status(),
            "checks": self.checks.iter().map(|c| json!({"name": c.name, "status": c.status, "url": c.url})).collect::<Vec<_>>(),
        })
    }
}

/// A check run or a commit status from statusCheckRollup.
fn check(v: &Value) -> Option<Check> {
    let up = |k: &str| v[k].as_str().unwrap_or_default().to_uppercase();
    let (name, status, url) = if v["__typename"] == "StatusContext" {
        let status = match up("state").as_str() {
            "SUCCESS" => "success",
            "PENDING" | "EXPECTED" => "pending",
            _ => "failed",
        };
        (v["context"].as_str()?, status, v["targetUrl"].as_str())
    } else {
        let status = match (up("status").as_str(), up("conclusion").as_str()) {
            ("COMPLETED", "SUCCESS" | "NEUTRAL") => "success",
            ("COMPLETED", "SKIPPED") => "skipped",
            ("COMPLETED", "CANCELLED") => "canceled",
            ("COMPLETED", _) => "failed",
            ("IN_PROGRESS", _) => "running",
            _ => "pending",
        };
        (v["name"].as_str()?, status, v["detailsUrl"].as_str())
    };
    Some(Check { name: name.into(), status: status.into(), url: url.filter(|u| !u.is_empty()).map(String::from) })
}

fn parse_pr(v: &Value) -> Option<Pr> {
    Some(Pr {
        number: v["number"].as_u64()?,
        title: v["title"].as_str()?.into(),
        url: v["url"].as_str().unwrap_or_default().into(),
        state: v["state"].as_str().unwrap_or_default().into(),
        draft: v["isDraft"].as_bool().unwrap_or(false),
        author: v["author"]["login"].as_str().unwrap_or_default().into(),
        review: v["reviewDecision"].as_str().filter(|s| !s.is_empty()).map(String::from),
        mergeable: v["mergeable"].as_str().map(String::from),
        comments: v["comments"].as_array().map_or(0, Vec::len),
        checks: v["statusCheckRollup"].as_array().map(|a| a.iter().filter_map(check).collect()).unwrap_or_default(),
    })
}

fn gh(cwd: &str, args: &[&str]) -> Result<String, String> {
    crate::git::run(cwd, 20, "gh", args)
}

/// Whether the PR's head is in one of repos, as `owner/name`: a fork's branch can have the same name.
fn head_in(v: &Value, repos: &[String]) -> bool {
    let head = format!("{}/{}", v["headRepositoryOwner"]["login"].as_str().unwrap_or_default(), v["headRepository"]["name"].as_str().unwrap_or_default());
    repos.iter().any(|r| r.eq_ignore_ascii_case(&head))
}

/// The open or last pull request of branch from one of repos, or None when it has none.
fn fetch_pr(cwd: &str, branch: &str, repos: &[String]) -> Result<Option<Pr>, String> {
    let fields = "number,title,url,state,isDraft,author,reviewDecision,mergeable,comments,statusCheckRollup,headRepository,headRepositoryOwner";
    let out = gh(cwd, &["pr", "list", "--head", branch, "--state", "all", "--limit", "20", "--json", fields])?;
    let list: Vec<Value> = serde_json::from_str(&out).unwrap_or_default();
    let mine: Vec<&Value> = list.iter().filter(|v| head_in(v, repos)).collect();
    let pick = mine.iter().find(|v| v["state"] == "OPEN").or(mine.first());
    Ok(pick.and_then(|v| parse_pr(v)))
}

type Key = (String, String);
static PRS: LazyLock<Mutex<HashMap<Key, (Instant, Option<Pr>)>>> = LazyLock::new(Default::default);
static PR_BUSY: LazyLock<Mutex<HashSet<Key>>> = LazyLock::new(Default::default);

/// The cached PR of the branch checked out at cwd, pushed to one of repos (`owner/name`).
/// Fetched again in the background when stale.
pub fn pr(cwd: &str, branch: &str, repos: Vec<String>) -> Option<Pr> {
    if matches!(branch, "main" | "master") || branch.starts_with('(') {
        return None;
    }
    let key = (cwd.to_string(), branch.to_string());
    let cached = PRS.lock().unwrap().get(&key).cloned();
    let stale = |(at, pr): &(Instant, Option<Pr>)| at.elapsed() > if pr.as_ref().is_some_and(|p| p.status() == Some("running")) { RUNNING_TTL } else { PR_TTL };
    if cached.as_ref().is_none_or(stale) && PR_BUSY.lock().unwrap().insert(key.clone()) {
        std::thread::spawn(move || {
            let fetched = fetch_pr(&key.0, &key.1, &repos);
            let mut items = PRS.lock().unwrap();
            // A failed lookup keeps the PR shown so far.
            let pr = fetched.unwrap_or_else(|_| items.get(&key).and_then(|(_, p)| p.clone()));
            items.insert(key.clone(), (Instant::now(), pr));
            PR_BUSY.lock().unwrap().remove(&key);
        });
    }
    cached.and_then(|(_, p)| p)
}

#[derive(Clone, Default)]
struct Inbox {
    loaded: bool,
    reviews: Vec<Value>,
    authored: Vec<Value>,
    issues: Vec<Value>,
    errors: Vec<(String, String)>,
}

static INBOX: LazyLock<Mutex<(Option<Instant>, Inbox)>> = LazyLock::new(Default::default);
static INBOX_BUSY: Mutex<bool> = Mutex::new(false);

/// A search result: a pull request or an issue anywhere on GitHub.
fn item(v: &Value) -> Option<Value> {
    let repo = v["repository"]["nameWithOwner"].as_str()?;
    let number = v["number"].as_u64()?;
    Some(json!({
        "key": format!("{repo}#{number}"),
        "number": number,
        "title": v["title"].as_str().unwrap_or_default(),
        "url": v["url"].as_str().unwrap_or_default(),
        "repo": repo,
        "author": v["author"]["login"].as_str().unwrap_or_default(),
        "draft": v["isDraft"].as_bool().unwrap_or(false),
        "updated": v["updatedAt"].as_str().unwrap_or_default(),
        "labels": v["labels"].as_array().map(|a| a.iter().filter_map(|l| l["name"].as_str()).collect::<Vec<_>>()).unwrap_or_default(),
    }))
}

fn search(kind: &str, filter: &str, fields: &str) -> Result<Vec<Value>, String> {
    let out = gh("/", &["search", kind, filter, "--state=open", "--limit", "50", "--json", fields])?;
    let v: Value = serde_json::from_str(&out).map_err(|e| format!("gh printed no JSON: {e}"))?;
    Ok(v.as_array().map(|a| a.iter().filter_map(item).collect()).unwrap_or_default())
}

fn fetch_inbox() {
    let prs = "number,title,url,repository,author,isDraft,updatedAt";
    let (reviews, authored, issues) = std::thread::scope(|s| {
        let reviews = s.spawn(|| search("prs", "--review-requested=@me", prs));
        let authored = s.spawn(|| search("prs", "--author=@me", prs));
        let issues = search("issues", "--assignee=@me", "number,title,url,repository,author,labels,updatedAt");
        (reviews.join().unwrap(), authored.join().unwrap(), issues)
    });
    let mut state = INBOX.lock().unwrap();
    let inbox = &mut state.1;
    inbox.errors.clear();
    // On an error the old list stays, so GitHub being away empties nothing.
    for (what, list, new) in [("Review requests", &mut inbox.reviews, reviews), ("Your pull requests", &mut inbox.authored, authored), ("Issues", &mut inbox.issues, issues)] {
        match new {
            Ok(new) => *list = new,
            Err(e) => inbox.errors.push((what.into(), e)),
        }
    }
    inbox.loaded = true;
    state.0 = Some(Instant::now());
    *INBOX_BUSY.lock().unwrap() = false;
}

/// The GitHub part of the web app's state. Starts a fetch in the background when the lists are old.
pub fn state() -> Value {
    let (at, inbox) = INBOX.lock().unwrap().clone();
    let mut busy = INBOX_BUSY.lock().unwrap();
    if !*busy && at.is_none_or(|at| at.elapsed() > INBOX_TTL) {
        *busy = true;
        std::thread::spawn(fetch_inbox);
    }
    json!({
        "loading": !inbox.loaded,
        "errors": inbox.errors.iter().map(|(w, e)| json!([w, e])).collect::<Vec<_>>(),
        "reviews": inbox.reviews,
        "authored": inbox.authored,
        "issues": inbox.issues,
    })
}

/// Fetch everything again on the next lookup.
pub fn refresh() {
    INBOX.lock().unwrap().0 = None;
    for (at, _) in PRS.lock().unwrap().values_mut() {
        *at = Instant::now().checked_sub(PR_TTL * 2).unwrap_or(*at);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_github_remotes_apart() {
        assert_eq!(forge("git@github.com:acme/app.git"), ("github", Some("acme/app".into())));
        assert_eq!(forge("https://github.com/acme/app"), ("github", Some("acme/app".into())));
        assert_eq!(forge("ssh://git@github.com/acme/app.git"), ("github", Some("acme/app".into())));
        assert_eq!(forge("git@gitlab.com:acme/app.git"), ("gitlab", None));
    }

    #[test]
    fn reads_a_pull_request_with_checks() {
        let v: Value = serde_json::from_str(
            r#"{"number":7,"title":"Add x","url":"https://github.com/a/b/pull/7","state":"OPEN","isDraft":true,
            "author":{"login":"anna"},"reviewDecision":"REVIEW_REQUIRED","mergeable":"MERGEABLE","comments":[{},{}],
            "statusCheckRollup":[
              {"__typename":"CheckRun","name":"test","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"https://x/1"},
              {"__typename":"CheckRun","name":"lint","status":"IN_PROGRESS","conclusion":"","detailsUrl":""},
              {"__typename":"StatusContext","context":"ci/old","state":"SUCCESS","targetUrl":"https://x/2"}]}"#,
        )
        .unwrap();
        let pr = parse_pr(&v).unwrap();
        assert_eq!((pr.number, pr.draft, pr.comments, pr.author.as_str()), (7, true, 2, "anna"));
        assert_eq!(pr.checks.iter().map(|c| c.status.as_str()).collect::<Vec<_>>(), ["failed", "running", "success"]);
        assert_eq!(pr.checks[1].url, None);
        assert_eq!(pr.status(), Some("failed"));
    }

    #[test]
    fn reads_a_search_result() {
        let v: Value = serde_json::from_str(r#"{"number":3,"title":"Bug","url":"u","repository":{"name":"b","nameWithOwner":"a/b"},"author":{"login":"x"},"labels":[{"name":"bug"}],"updatedAt":"2026-01-01T00:00:00Z"}"#).unwrap();
        let it = item(&v).unwrap();
        assert_eq!(it["key"], "a/b#3");
        assert_eq!(it["labels"][0], "bug");
    }
}
