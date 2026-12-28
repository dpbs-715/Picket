//! Direct dependency checks for the native production module tree. These run only
//! under cargo test. Inspect Rust syntax, not comments, strings or fixture scripts.
use std::{
    fs,
    path::{Path, PathBuf},
};
use syn::{
    Attribute, ItemMod, ItemUse, Meta, Token, UseTree,
    punctuated::Punctuated,
    visit::{self, Visit},
};

const OWNERS: &[&str] = &[
    "repository",
    "workbench",
    "actions",
    "runner",
    "models",
    "skills",
    "pi_runtime",
];

fn permits(owner: &str, dependency: &str) -> bool {
    if matches!(dependency, "commands" | "foundation" | "*" | "self") {
        return false;
    }
    match owner {
        // Repository-local runner::GitReader is not the application service crate::runner.
        "repository" => matches!(
            dependency,
            "repository"
                | "bounded_cache"
                | "command_output"
                | "error"
                | "git_env"
                | "i18n"
                | "process_group"
                | "repo_lock"
                | "temporary"
                | "time"
        ),
        "workbench" | "actions" | "runner" => {
            !matches!(
                dependency,
                "tray" | "window_motion" | "tools_window" | "startup_splash" | "workbench"
            ) || (owner == "workbench" && dependency == "workbench")
        }
        _ => dependency != "workbench",
    }
}

fn diagnostic_only(condition: &Meta) -> bool {
    match condition {
        Meta::Path(path) => path.is_ident("test"),
        Meta::NameValue(pair) if pair.path.is_ident("feature") => {
            matches!(&pair.value, syn::Expr::Lit(value) if matches!(&value.lit, syn::Lit::Str(name) if name.value() == "smoke-harness"))
        }
        Meta::List(list) if list.path.is_ident("any") => list
            .parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated)
            .is_ok_and(|items| items.iter().all(diagnostic_only)),
        _ => false,
    }
}

fn diagnostics(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|attr| {
        attr.path().is_ident("cfg")
            && attr
                .parse_args::<Meta>()
                .is_ok_and(|condition| diagnostic_only(&condition))
    })
}

struct Dependencies<'a> {
    owner: &'a str,
    // The logical module directory, whether defined inline, in name.rs or name/mod.rs.
    module: PathBuf,
    errors: &'a mut Vec<String>,
}

impl Dependencies<'_> {
    fn inspect(&mut self, segments: &[String]) {
        let Some(first) = segments.first() else {
            return;
        };
        let depth = self.module.components().count();
        let root = match first.as_str() {
            "crate" => 1,
            "super" if segments.iter().take_while(|part| *part == "super").count() == depth => {
                depth
            }
            // Repository URL parsing uses tauri's URL re-export, not native IPC.
            "tauri"
                if matches!(
                    self.owner,
                    "workbench" | "repository" | "actions" | "runner"
                ) =>
            {
                if segments.get(1).is_none_or(|part| part != "Url") {
                    self.reject(segments);
                }
                return;
            }
            _ => return,
        };
        if !segments
            .get(root)
            .is_some_and(|target| permits(self.owner, target))
        {
            self.reject(segments);
        }
    }

    fn reject(&mut self, segments: &[String]) {
        self.errors.push(format!(
            "{} -> {}",
            self.module.display(),
            segments.join("::")
        ));
    }

    fn imports(&mut self, tree: &UseTree, prefix: &mut Vec<String>) {
        let segment = match tree {
            UseTree::Group(group) => {
                for item in &group.items {
                    self.imports(item, prefix);
                }
                return;
            }
            UseTree::Path(path) => {
                prefix.push(path.ident.to_string());
                self.imports(&path.tree, prefix);
                prefix.pop();
                return;
            }
            UseTree::Name(name) => name.ident.to_string(),
            UseTree::Rename(rename) => rename.ident.to_string(),
            UseTree::Glob(_) => "*".into(),
        };
        prefix.push(segment);
        self.inspect(prefix);
        prefix.pop();
    }

    fn visit_source(&mut self) {
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join(&self.module);
        let file = if base.with_extension("rs").is_file() {
            base.with_extension("rs")
        } else {
            base.join("mod.rs")
        };
        let text =
            fs::read_to_string(&file).unwrap_or_else(|err| panic!("{}: {err}", file.display()));
        let syntax =
            syn::parse_file(&text).unwrap_or_else(|err| panic!("{}: {err}", file.display()));
        self.visit_file(&syntax);
    }
}

impl<'ast> Visit<'ast> for Dependencies<'_> {
    fn visit_item_mod(&mut self, item: &'ast ItemMod) {
        if diagnostics(&item.attrs) {
            return;
        }
        self.module.push(item.ident.to_string());
        if item.content.is_some() {
            visit::visit_item_mod(self, item);
        } else {
            self.visit_source();
        }
        self.module.pop();
    }

    fn visit_item_use(&mut self, item: &'ast ItemUse) {
        if !diagnostics(&item.attrs) {
            self.imports(&item.tree, &mut Vec::new());
        }
    }

    fn visit_item_fn(&mut self, item: &'ast syn::ItemFn) {
        if !diagnostics(&item.attrs) {
            visit::visit_item_fn(self, item);
        }
    }

    // pub(crate) and pub(super) are visibility modifiers, not dependencies.
    fn visit_visibility(&mut self, _: &'ast syn::Visibility) {}

    fn visit_path(&mut self, path: &'ast syn::Path) {
        if path
            .segments
            .first()
            .is_some_and(|s| s.ident == "crate" || s.ident == "super" || s.ident == "tauri")
        {
            self.inspect(
                &path
                    .segments
                    .iter()
                    .map(|s| s.ident.to_string())
                    .collect::<Vec<_>>(),
            );
        }
        visit::visit_path(self, path);
    }
}

#[test]
fn native_domains_respect_application_and_repository_boundaries() {
    let mut errors = Vec::new();
    for &owner in OWNERS {
        Dependencies {
            owner,
            module: owner.into(),
            errors: &mut errors,
        }
        .visit_source();
    }
    assert!(
        errors.is_empty(),
        "Forbidden native dependencies:\n{}",
        errors.join("\n")
    );
}

#[test]
fn only_the_application_layer_composes_domains_and_never_through_ipc() {
    for &domain in OWNERS {
        assert!(!permits(domain, "commands"));
        assert!(!permits(domain, "foundation"));
        if matches!(domain, "actions" | "runner") {
            assert!(!permits(domain, "tray"));
            assert!(!permits(domain, "tools_window"));
        }
        if domain != "workbench" {
            assert!(permits("workbench", domain));
            assert!(!permits(domain, "workbench"));
        }
        if domain != "repository" {
            assert!(!permits("repository", domain));
        }
    }
}

#[test]
fn detects_nested_imports_aliases_and_qualified_paths_not_local_names() {
    let file = syn::parse_file(
        r#"
        use crate::{repository::runner::GitReader, actions::{self as tasks, types::*}};
        use runner::GitReader;
        pub(crate) struct Reader;
        pub(super) fn available() {}
        #[cfg(test)] fn fixture() { crate::foundation::smoke(); }
        mod nested {
            pub use super::super::workbench as app;
            fn read() { crate::runner::start(); let _ = "crate::commands::test"; }
        }
        #[cfg(test)] mod tests { use crate::models; }
        #[cfg(any(test, feature = "smoke-harness"))] mod smoke;
        #[cfg(any(test, target_os = "macos"))] use crate::commands;
    "#,
    )
    .unwrap();
    let mut errors = Vec::new();
    Dependencies {
        owner: "repository",
        module: "repository".into(),
        errors: &mut errors,
    }
    .visit_file(&file);
    assert_eq!(
        errors,
        [
            "repository -> crate::actions::self",
            "repository -> crate::actions::types::*",
            "repository/nested -> super::super::workbench",
            "repository/nested -> crate::runner::start",
            "repository -> crate::commands",
        ]
    );
}
