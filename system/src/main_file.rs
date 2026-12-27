//! Which file of a Windows program is the program itself. The installer asks this before anything is
//! moved, and the system when it makes a program out of the files.

/// How far below the folder of a program its own file can lie.
pub const DEEPEST: usize = 3;

/// Whether this file can be the program, and not only something that belongs to it.
pub fn can_be_program(path: &str) -> bool {
    let name = path.rsplit(['\\', '/']).next().unwrap_or_default().to_lowercase();
    let Some(stem) = name.strip_suffix(".exe") else { return false };
    !stem.starts_with("unins") && !["uninst", "setup", "update", "crash", "helper"].iter().any(|word| stem.contains(word))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers_are_no_programs() {
        assert!(can_be_program("Tool\\bin\\Tool.EXE") && can_be_program("a/b.exe"));
        for name in ["unins000.exe", "Uninstall Tool.exe", "x/Setup.exe", "CrashReport.exe", "tool.dll", "exe"] {
            assert!(!can_be_program(name), "{name}");
        }
    }
}
