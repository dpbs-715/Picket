//! Strictly validated localhost URL launcher for Run services.

use super::types::validate_local_http_url;
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
};

pub fn open_local_url_in_browser(raw_url: &str, locale: LanguageKind) -> Result<(), AppError> {
    let valid = validate_local_http_url(raw_url).map_err(|_| {
        AppError::runner(
            AppErrorCode::RunnerInvalidInput,
            i18n::runner::invalid_local_url(locale),
        )
    })?;
    let status = std::process::Command::new("/usr/bin/open")
        .arg(&valid)
        .status()
        .map_err(|err| {
            AppError::runner(
                AppErrorCode::RunnerFailed,
                i18n::runner::open_local_url_failed(locale, &err.to_string()),
            )
        })?;
    if !status.success() {
        return Err(AppError::runner(
            AppErrorCode::RunnerFailed,
            i18n::runner::open_local_url_failed(locale, &format!("open exited with {status}")),
        ));
    }
    Ok(())
}
