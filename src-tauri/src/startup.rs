//! Files the app was started with: "Open with" in the file manager, a double click on an associated file, or
//! the command line. The UI asks for them once after it is built.
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Files from the command line; empty once the UI has taken them, so a reload does not open them again
pub struct StartupFiles(Mutex<Vec<String>>);

impl StartupFiles {
    pub fn from_env() -> Self {
        let cwd = std::env::current_dir().unwrap_or_default();
        Self(Mutex::new(file_args(std::env::args_os().skip(1), &cwd)))
    }

    fn take(&self) -> Vec<String> {
        self.0.lock().map(|mut files| std::mem::take(&mut *files)).unwrap_or_default()
    }
}

/// Existing regular files among the arguments (without the program name) as full paths; switches are skipped
fn file_args(args: impl Iterator<Item = OsString>, cwd: &Path) -> Vec<String> {
    args.filter(|a| !a.to_string_lossy().starts_with('-'))
        .map(|a| cwd.join(PathBuf::from(a)))
        .filter(|p| p.is_file())
        .map(|p| p.display().to_string())
        .collect()
}

#[tauri::command]
pub fn startup_files(files: tauri::State<StartupFiles>) -> Vec<String> {
    files.take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_existing_files() {
        let dir = std::env::temp_dir().join(format!("kizamubeam-startup-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("Schild für Tür.lbrn2");
        std::fs::write(&file, "x").unwrap();
        let args = ["--flag", "missing.kzb", "Schild für Tür.lbrn2", dir.to_str().unwrap(), file.to_str().unwrap()];
        let found = file_args(args.iter().map(OsString::from), &dir);
        std::fs::remove_dir_all(&dir).unwrap();
        // Relative and full paths work; the switch, the missing file and the folder are left out
        assert_eq!(found, vec![file.display().to_string(); 2]);
    }

    #[test]
    fn files_are_handed_out_once() {
        let files = StartupFiles(Mutex::new(vec!["a.kzb".into()]));
        assert_eq!(files.take(), vec!["a.kzb".to_string()]);
        assert!(files.take().is_empty());
    }
}
