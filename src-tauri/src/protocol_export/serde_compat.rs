//! ts-rs 12 cannot distinguish a decoder policy from a change to the wire shape.
//! Check the Serde vocabulary of our TS derives before exporting, so a new
//! unsupported directive fails the build instead of disappearing in macro noise.
use std::{fs, path::Path};
use syn::{Attribute, Item, Meta, Token, punctuated::Punctuated};

fn derives_ts(meta: &Meta) -> bool {
    let Meta::List(list) = meta else { return false };
    if list.path.is_ident("cfg_attr") {
        return list
            .parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated)
            .is_ok_and(|items| items.iter().skip(1).any(derives_ts));
    }
    list.path.is_ident("derive")
        && list
            .parse_args_with(Punctuated::<syn::Path, Token![,]>::parse_terminated)
            .is_ok_and(|paths| {
                paths
                    .iter()
                    .any(|path| path.segments.last().is_some_and(|s| s.ident == "TS"))
            })
}

// Decoder-only rules are exercised by the workbench and Pi wire tests.
const DEFAULT_DECODERS: &[&str] = &[
    "deserialize_language_or_default",
    "deserialize_theme_or_default",
    "deserialize_approval_mode_or_default",
];

fn check_attribute(owner: &syn::Ident, attr: &Meta) -> syn::Result<()> {
    let Meta::List(list) = attr else {
        return Ok(());
    };
    if list.path.is_ident("cfg_attr") {
        let nested = list.parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated)?;
        return nested
            .iter()
            .skip(1)
            .try_for_each(|meta| check_attribute(owner, meta));
    }
    if !list.path.is_ident("serde") {
        return Ok(());
    }
    list.parse_nested_meta(|meta| {
        let key = meta.path.require_ident()?.to_string();
        let value = if meta.input.peek(Token![=]) {
            Some(meta.value()?.parse::<syn::LitStr>()?.value())
        } else {
            None
        };
        let reviewed = match key.as_str() {
            "rename"
            | "rename_all"
            | "rename_all_fields"
            | "tag"
            | "default"
            | "skip_serializing_if"
            | "flatten"
            | "deny_unknown_fields" => true,
            "other" => owner == "PiErrorCode",
            // Validates the range without changing the JSON number on the wire.
            "try_from" => owner == "ModelTemperature" && value.as_deref() == Some("f64"),
            "deserialize_with" => value
                .as_deref()
                .is_some_and(|name| DEFAULT_DECODERS.contains(&name)),
            _ => false,
        };
        if reviewed {
            return Ok(());
        }
        let detail = value.map_or_else(String::new, |s| format!(" = {s:?}"));
        Err(meta.error(format!(
            "{owner}: review #[serde({key}{detail})] against the TypeScript wire contract"
        )))
    })
}

fn check_items(items: Vec<Item>) -> syn::Result<()> {
    for item in items {
        let input: syn::DeriveInput = match item {
            Item::Struct(item) => item.into(),
            Item::Enum(item) => item.into(),
            Item::Mod(module) => {
                if let Some((_, items)) = module.content {
                    check_items(items)?;
                }
                continue;
            }
            _ => continue,
        };
        if !input.attrs.iter().any(|a| derives_ts(&a.meta)) {
            continue;
        }
        let check = |attrs: &[Attribute]| {
            attrs
                .iter()
                .try_for_each(|a| check_attribute(&input.ident, &a.meta))
        };
        check(&input.attrs)?;
        let check_fields =
            |fields: &syn::Fields| fields.iter().try_for_each(|field| check(&field.attrs));
        match input.data {
            syn::Data::Struct(item) => check_fields(&item.fields)?,
            syn::Data::Enum(item) => {
                for variant in item.variants {
                    check(&variant.attrs)?;
                    check_fields(&variant.fields)?;
                }
            }
            syn::Data::Union(_) => unreachable!(),
        }
    }
    Ok(())
}

pub(super) fn check_sources(dir: &Path) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if entry.file_type().unwrap().is_dir() {
            check_sources(&path);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            let source = fs::read_to_string(&path).unwrap();
            if source.contains("TS") {
                syn::parse_file(&source)
                    .and_then(|file| check_items(file.items))
                    .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
            }
        }
    }
}

#[test]
fn rejects_unreviewed_wire_changes_but_not_private_storage_attributes() {
    let check = |source| check_items(syn::parse_file(source).unwrap().items);
    check(r#"struct Private { #[serde(alias = "old")] value: String }"#).unwrap();
    for source in [
        r#"#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))] struct Reply { #[serde(serialize_with = "as_text")] value: u32 }"#,
        r#"#[derive(TS)] enum Input { Item { #[serde(deserialize_with = "new_decoder")] value: String } }"#,
        r#"#[derive(ts_rs::TS)] enum Status { #[serde(other)] Unknown }"#,
        r#"#[derive(TS)] #[serde(try_from = "String")] struct ModelTemperature(f64);"#,
        r#"#[derive(TS)] #[serde(try_from = "f64")] struct Other(f64);"#,
        r#"#[derive(TS)] struct Reply { #[cfg_attr(test, serde(skip_deserializing))] name: String }"#,
    ] {
        assert!(
            check(source)
                .unwrap_err()
                .to_string()
                .contains("review #[serde")
        );
    }
}
