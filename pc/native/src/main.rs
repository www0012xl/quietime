//! quietime-helper — small, dependency-free Windows control helper for 静刻 (Quietime).
//!
//! Commands (always prints one JSON line):
//!   status                         -> current master volume + mute state
//!   mute | unmute | toggle         -> change mute state
//!   set <0-100>                    -> set master volume and unmute
//!   restore <0-100> <0|1>          -> set master volume and mute state (used to undo a session)
//!   lock                           -> lock the workstation
//!   display-off | display-on       -> turn the monitor off / wake it
//!   sleep                          -> put the PC to sleep
//!   noop                           -> do nothing (used by tests / previews)

use std::fmt::Write as _;

use windows::core::{s, w, PCSTR};
use windows::Win32::Foundation::{GetLastError, HMODULE};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

struct Audio {
    endpoint: IAudioEndpointVolume,
}

impl Audio {
    fn open() -> Result<Self, String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("无法访问音频设备: {e}"))?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| format!("未找到可用的播放设备: {e}"))?;
            let endpoint: IAudioEndpointVolume = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("无法控制默认播放设备: {e}"))?;
            Ok(Self { endpoint })
        }
    }

    fn muted(&self) -> Result<bool, String> {
        unsafe {
            self.endpoint
                .GetMute()
                .map(|v| v.as_bool())
                .map_err(|e| format!("读取静音状态失败: {e}"))
        }
    }

    fn scalar(&self) -> Result<f32, String> {
        unsafe {
            self.endpoint
                .GetMasterVolumeLevelScalar()
                .map_err(|e| format!("读取音量失败: {e}"))
        }
    }

    fn set_muted(&self, muted: bool) -> Result<(), String> {
        unsafe {
            self.endpoint
                .SetMute(muted, std::ptr::null())
                .map_err(|e| format!("设置静音失败: {e}"))
        }
    }

    fn set_scalar(&self, scalar: f32) -> Result<(), String> {
        let clamped = scalar.clamp(0.0, 1.0);
        unsafe {
            self.endpoint
                .SetMasterVolumeLevelScalar(clamped, std::ptr::null())
                .map_err(|e| format!("设置音量失败: {e}"))
        }
    }

    fn json(&self) -> Result<String, String> {
        let muted = self.muted()?;
        let scalar = self.scalar()?;
        let percent = (scalar * 100.0).round().clamp(0.0, 100.0) as u32;
        Ok(format!(
            "{{\"ok\":true,\"muted\":{muted},\"volume\":{percent},\"scalar\":{scalar:.4}}}"
        ))
    }
}

fn parse_percent(raw: Option<&String>) -> Result<f32, String> {
    let value: f32 = raw
        .ok_or_else(|| "缺少音量参数 (0-100)".to_string())?
        .parse()
        .map_err(|_| "音量参数不是有效数字".to_string())?;
    if !value.is_finite() || !(0.0..=100.0).contains(&value) {
        return Err("音量参数需在 0-100 之间".to_string());
    }
    Ok(value / 100.0)
}

fn audio_command(action: &str, args: &[String]) -> Result<String, String> {
    // Commands that never touch audio are handled before opening an endpoint,
    // so locking/sleeping still works even when no playback device exists.
    match action {
        "lock" => return lock_workstation(),
        "display-off" => return monitor_power(2),
        "display-on" => return monitor_power(-1),
        "sleep" => return suspend(),
        "noop" => return Ok("{\"ok\":true,\"action\":\"noop\"}".to_string()),
        _ => {}
    }

    let audio = Audio::open()?;
    match action {
        "status" => audio.json(),
        "mute" => {
            audio.set_muted(true)?;
            audio.json()
        }
        "unmute" => {
            audio.set_muted(false)?;
            audio.json()
        }
        "toggle" => {
            let next = !audio.muted()?;
            audio.set_muted(next)?;
            audio.json()
        }
        "set" => {
            let scalar = parse_percent(args.first())?;
            audio.set_scalar(scalar)?;
            audio.set_muted(false)?;
            audio.json()
        }
        "restore" => {
            let scalar = parse_percent(args.first())?;
            let want_mute = match args.get(1).map(String::as_str) {
                Some("1") | Some("true") => true,
                Some("0") | Some("false") => false,
                _ => return Err("restore 需要静音参数 0 或 1".to_string()),
            };
            audio.set_scalar(scalar)?;
            audio.set_muted(want_mute)?;
            audio.json()
        }
        other => Err(format!("未知命令: {other}")),
    }
}

fn last_error_text(context: &str) -> String {
    let code = unsafe { GetLastError() };
    format!("{context} (Windows error {})", code.0)
}

unsafe fn load_symbol<T: Copy>(dll: windows::core::PCWSTR, name: PCSTR, context: &str) -> Result<T, String> {
    let module: HMODULE = LoadLibraryW(dll).map_err(|e| format!("{context}: 无法加载系统库 ({e})"))?;
    let proc = GetProcAddress(module, name).ok_or_else(|| format!("{context}: 无法找到系统接口"))?;
    Ok(std::mem::transmute_copy(&proc))
}

fn lock_workstation() -> Result<String, String> {
    unsafe {
        let f: unsafe extern "system" fn() -> i32 = load_symbol(w!("user32.dll"), s!("LockWorkStation"), "锁屏")?;
        if f() == 0 {
            return Err(last_error_text("锁屏失败"));
        }
    }
    Ok("{\"ok\":true,\"action\":\"lock\"}".to_string())
}

fn monitor_power(power: i32) -> Result<String, String> {
    // Signature kept as raw primitives to stay ABI-compatible without pulling extra Win32 features.
    type SendMessageTimeoutW = unsafe extern "system" fn(isize, u32, usize, isize, u32, u32, *mut usize) -> isize;
    const HWND_BROADCAST: isize = 0xFFFF;
    const WM_SYSCOMMAND: u32 = 0x0112;
    const SC_MONITORPOWER: usize = 0xF170;
    const SMTO_ABORTIFHUNG: u32 = 0x0002;

    unsafe {
        let f: SendMessageTimeoutW = load_symbol(w!("user32.dll"), s!("SendMessageTimeoutW"), "显示器控制")?;
        let mut result: usize = 0;
        let ok = f(
            HWND_BROADCAST,
            WM_SYSCOMMAND,
            SC_MONITORPOWER,
            power as isize,
            SMTO_ABORTIFHUNG | 0x0001, // SMTO_BLOCK too, so the request is delivered before we exit
            1500,
            &mut result as *mut usize,
        );
        if ok == 0 {
            return Err(last_error_text("切换显示器电源失败"));
        }
    }
    let action = if power == 2 { "display-off" } else { "display-on" };
    Ok(format!("{{\"ok\":true,\"action\":\"{action}\"}}"))
}

fn suspend() -> Result<String, String> {
    unsafe {
        let f: unsafe extern "system" fn(i32, i32, i32) -> i32 =
            load_symbol(w!("powrprof.dll"), s!("SetSuspendState"), "睡眠")?;
        if f(0, 0, 0) == 0 {
            return Err(last_error_text("进入睡眠失败"));
        }
    }
    Ok("{\"ok\":true,\"action\":\"sleep\"}".to_string())
}

fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' | '\r' | '\t' => out.push(' '),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let action = args.first().map(String::as_str).unwrap_or("status");
    let rest = if args.len() > 1 { &args[1..] } else { &[][..] };

    let result = std::panic::catch_unwind(|| audio_command(action, rest)).unwrap_or_else(|_| {
        Err("系统控制助手发生内部错误".to_string())
    });

    match result {
        Ok(json) => println!("{json}"),
        Err(message) => {
            println!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&message));
            std::process::exit(1);
        }
    }
}
