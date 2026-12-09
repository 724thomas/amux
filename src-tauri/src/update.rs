//! Is there a newer amux on GitHub? Asked once when the window opens, for the
//! empty start screen (src/lib/update.svelte.ts).
//!
//! amux is installed by building `main` from source, and the version number
//! does not move with every change (0.5.0 for months, the last GitHub release
//! is older still), so "newer" means newer commits on `main` than the one this
//! build came from. Three public GitHub requests, no sign-in, no personal data:
//! the head of `main`, how the build's commit compares with it, and `main`'s
//! version number (its package.json).

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

const REPO: &str = "724thomas/amux";
const BRANCH: &str = "main";
/// The newest commit titles shown on the start screen.
const TITLES: usize = 5;

#[derive(Debug, Serialize, PartialEq)]
pub struct UpdateInfo {
    /// Head of `main` on GitHub.
    pub latest_commit: String,
    /// Its date (ISO 8601).
    pub latest_date: Option<String>,
    /// `main`'s version number (package.json), when it could be read.
    pub latest_version: Option<String>,
    /// Commits on `main` the build does not have. None: the build's commit is
    /// not on GitHub (built from unpushed work), so there is no counting.
    pub new_commits: Option<u64>,
    /// Commits in the build that `main` does not have.
    pub local_only: Option<u64>,
    /// Titles of the newest of `new_commits`, newest first.
    pub titles: Vec<String>,
}

/// `commit`: the full commit the running build came from, if known.
#[tauri::command]
pub async fn update_check(commit: Option<String>) -> Result<UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(move || check(commit.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

fn agent() -> ureq::Agent {
    let tls = ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build();
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(10)))
        .tls_config(tls)
        .http_status_as_error(false)
        .build();
    ureq::Agent::new_with_config(config)
}

/// GET `url`: the body on a 2xx, `Ok(None)` on a 404, else an error.
fn get(agent: &ureq::Agent, url: &str) -> Result<Option<String>, String> {
    let mut response = agent
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", concat!("amux/", env!("CARGO_PKG_VERSION")))
        .call()
        .map_err(|e| e.to_string())?;
    match response.status().as_u16() {
        200..=299 => response.body_mut().read_to_string().map(Some).map_err(|e| e.to_string()),
        404 => Ok(None),
        // 403 with no remaining quota is GitHub's rate limit (60 an hour here).
        code => Err(format!("GitHub 응답 {code}")),
    }
}

fn json(body: &str) -> Result<Value, String> {
    serde_json::from_str(body).map_err(|e| e.to_string())
}

fn check(commit: Option<&str>) -> Result<UpdateInfo, String> {
    let agent = agent();
    let head = get(&agent, &format!("https://api.github.com/repos/{REPO}/commits/{BRANCH}"))?
        .ok_or_else(|| format!("{REPO} 의 {BRANCH} 를 찾지 못했습니다"))?;
    let head = json(&head)?;
    let latest_commit = head["sha"].as_str().ok_or("GitHub 응답에 커밋이 없습니다")?.to_string();
    let latest_date = head["commit"]["committer"]["date"].as_str().map(String::from);

    let (new_commits, local_only, titles) = match commit {
        Some(c) if c == latest_commit => (Some(0), Some(0), Vec::new()),
        Some(c) => match get(&agent, &format!("https://api.github.com/repos/{REPO}/compare/{c}...{latest_commit}"))? {
            Some(body) => compared(&json(&body)?),
            None => (None, None, Vec::new()),
        },
        None => (None, None, Vec::new()),
    };

    // Best effort: the screen still has the commit without it.
    let latest_version = get(&agent, &format!("https://raw.githubusercontent.com/{REPO}/{latest_commit}/package.json"))
        .ok()
        .flatten()
        .and_then(|body| json(&body).ok())
        .and_then(|pkg| pkg["version"].as_str().map(String::from));

    Ok(UpdateInfo { latest_commit, latest_date, latest_version, new_commits, local_only, titles })
}

/// From a `compare/<build>...<main>` answer: commits `main` has beyond the
/// build (`ahead_by`), the build's own (`behind_by`), and the newest titles.
fn compared(body: &Value) -> (Option<u64>, Option<u64>, Vec<String>) {
    let titles = body["commits"]
        .as_array()
        .map(|list| {
            list.iter()
                .rev()
                .filter_map(|c| c["commit"]["message"].as_str())
                .map(|m| m.lines().next().unwrap_or("").to_string())
                .take(TITLES)
                .collect()
        })
        .unwrap_or_default();
    (body["ahead_by"].as_u64(), body["behind_by"].as_u64(), titles)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn newest_titles_first_and_only_their_first_line() {
        let body = json!({
            "status": "ahead", "ahead_by": 7, "behind_by": 0,
            "commits": [
                { "commit": { "message": "old one\n\nbody" } },
                { "commit": { "message": "middle" } },
                { "commit": { "message": "newest\nmore" } },
            ],
        });
        assert_eq!(
            compared(&body),
            (Some(7), Some(0), vec!["newest".to_string(), "middle".to_string(), "old one".to_string()])
        );
    }

    #[test]
    fn at_most_a_few_titles() {
        let commits: Vec<Value> = (0..9).map(|i| json!({ "commit": { "message": format!("c{i}") } })).collect();
        let (_, _, titles) = compared(&json!({ "ahead_by": 9, "behind_by": 0, "commits": commits }));
        assert_eq!(titles, vec!["c8", "c7", "c6", "c5", "c4"]);
    }
}
