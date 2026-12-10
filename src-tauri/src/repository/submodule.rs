//! Read only the checked-out commit of an already tracked gitlink. Never stage or descend into its files.

use super::{
    Result, is_valid_local_keep_path,
    parse::{GitlinkChange, StatusEntry},
    runner::GitReader,
};
use std::{collections::BTreeMap, fs, path::Path};

pub(super) async fn working_gitlinks(
    reader: &GitReader,
    root: &Path,
    entries: &[StatusEntry],
) -> Result<BTreeMap<String, String>> {
    let mut pointers = BTreeMap::new();
    for entry in entries
        .iter()
        .filter(|entry| entry.gitlink == Some(GitlinkChange::Checkout))
    {
        if !is_valid_local_keep_path(&entry.path) {
            continue;
        }
        let checkout = root.join(&entry.path);
        if fs::canonicalize(&checkout).ok().as_deref() != Some(checkout.as_path())
            || !fs::symlink_metadata(checkout.join(".git"))
                .is_ok_and(|meta| meta.is_file() || meta.is_dir())
        {
            continue;
        }
        let output = reader
            .run(
                &checkout,
                &["rev-parse", "--show-prefix", "--verify", "HEAD^{commit}"],
            )
            .await?;
        if !output.success {
            continue;
        }
        // The empty prefix proves Git did not find an enclosing repository instead.
        let Some(oid) = output
            .bytes
            .strip_prefix(b"\n")
            .and_then(|bytes| bytes.strip_suffix(b"\n"))
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
        else {
            continue;
        };
        if matches!(oid.len(), 40 | 64)
            && oid.len() == entry.index_oid.len()
            && oid
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            && oid != entry.index_oid
        {
            pointers.insert(entry.path.clone(), oid.to_owned());
        }
    }
    Ok(pointers)
}
