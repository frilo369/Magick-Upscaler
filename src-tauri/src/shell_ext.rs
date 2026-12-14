//! Windows Explorer per-user context menu integration ("Upscale with Magick Upscaler").

use crate::error::AppResult;

#[cfg(windows)]
const REG_KEY: &str = r"Software\Classes\SystemFileAssociations\image\shell\MagickUpscaler";

#[tauri::command]
pub async fn shell_menu_status() -> AppResult<bool> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        Ok(hkcu.open_subkey(REG_KEY).is_ok())
    }
    #[cfg(not(windows))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub async fn shell_menu_set(enabled: bool) -> AppResult<bool> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if enabled {
            let exe = std::env::current_exe()?;
            let exe_s = exe.to_string_lossy().to_string();
            let (key, _) = hkcu.create_subkey(REG_KEY)?;
            key.set_value("", &"Upscale with Magick Upscaler")?;
            key.set_value("Icon", &format!("\"{exe_s}\",0"))?;
            let (cmd_key, _) = key.create_subkey("command")?;
            cmd_key.set_value("", &format!("\"{exe_s}\" \"%1\""))?;
            Ok(true)
        } else {
            let _ = hkcu.delete_subkey_all(REG_KEY);
            Ok(false)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(false)
    }
}
