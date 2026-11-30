// WASAPI 系统音频回环采集。
// cpal 的 WASAPI host 有个特性：把 eRender（输出）设备当输入设备用，
// 会自动开启 loopback 模式，直接拿到系统正在播放的混合音频。
//
// 数据链路设计：
//   音频回调线程 -> 下混为单声道 -> 累积缓冲
//   独立发送线程 -> 每 20ms 取一批 -> 通过 "audio:pcm" 事件推给前端
// 这样避免在实时音频回调里做 JSON 序列化（会导致爆音/丢帧），
// 同时把事件频率从 ~100Hz 降到 50Hz，且数据量减半（单声道）。
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Sample, SampleFormat, Stream, StreamConfig};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

static CAPTURING: AtomicBool = AtomicBool::new(false);
/// 实际采集采样率（0 表示尚未启动）
static SAMPLE_RATE: AtomicU32 = AtomicU32::new(0);
/// 已推送给前端的总帧数 / 最近峰值（仅用于诊断日志）
static SENT_FRAMES: AtomicU32 = AtomicU32::new(0);
static LAST_PEAK_BITS: AtomicU32 = AtomicU32::new(0);
static STREAM: Mutex<Option<Stream>> = Mutex::new(None);
/// 当前绑定的输出设备名。用户切换耳机/外接声卡后，旧流会一直静音，
/// 需要重新绑定（前端「重新连接」按钮会触发）。
static BOUND_DEVICE: Mutex<String> = Mutex::new(String::new());

fn log(msg: &str) {
    eprintln!("[MusicAni] {}", msg);
    // release 版是 windows 子系统，没有控制台；额外落一份文件便于排查
    if let Some(dir) = std::env::temp_dir().to_str() {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(format!("{}\\musicani-audio.log", dir))
        {
            let _ = writeln!(f, "{}", msg);
        }
    }
}

/// 启动系统音频采集。返回实际采样率，0 表示失败。
pub fn start_capture(app: AppHandle) -> u32 {
    if CAPTURING.load(Ordering::SeqCst) {
        return SAMPLE_RATE.load(Ordering::SeqCst);
    }

    let host = cpal::default_host();
    // 关键：用输出设备作为输入源 → WASAPI 自动 loopback
    let Some(device) = host.default_output_device() else {
        log("未找到系统输出设备");
        return 0;
    };
    let device_name = device.name().unwrap_or_else(|_| "未知设备".into());
    let config = match device.default_output_config() {
        Ok(c) => c,
        Err(e) => {
            log(&format!("读取输出设备配置失败: {}", e));
            return 0;
        }
    };

    let sample_rate = config.sample_rate().0;
    let channels = config.channels() as usize;
    let format = config.sample_format();
    let sc = StreamConfig {
        channels: config.channels(),
        sample_rate: config.sample_rate(),
        buffer_size: cpal::BufferSize::Default,
    };

    // 单声道累积缓冲：音频线程写入，发送线程取走
    let acc: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::with_capacity(sample_rate as usize)));
    let err_fn = |e| log(&format!("音频采集错误: {}", e));

    let acc_f32 = acc.clone();
    let acc_i16 = acc.clone();
    let acc_u16 = acc.clone();
    let acc_i8 = acc.clone();

    let build = || -> Result<Stream, cpal::BuildStreamError> {
        match format {
            SampleFormat::F32 => device.build_input_stream(
                &sc,
                move |data: &[f32], _| push_mono(&acc_f32, data, channels, |s| s),
                err_fn,
                None,
            ),
            SampleFormat::I16 => device.build_input_stream(
                &sc,
                move |data: &[i16], _| {
                    push_mono(&acc_i16, data, channels, |s| f32::from_sample(s))
                },
                err_fn,
                None,
            ),
            SampleFormat::U16 => device.build_input_stream(
                &sc,
                move |data: &[u16], _| {
                    push_mono(&acc_u16, data, channels, |s| f32::from_sample(s))
                },
                err_fn,
                None,
            ),
            _ => device.build_input_stream(
                &sc,
                move |data: &[i8], _| push_mono(&acc_i8, data, channels, |s| f32::from_sample(s)),
                err_fn,
                None,
            ),
        }
    };

    let stream = match build() {
        Ok(s) => s,
        Err(e) => {
            log(&format!("建立音频采集流失败: {}", e));
            return 0;
        }
    };
    if let Err(e) = stream.play() {
        log(&format!("启动音频采集失败: {}", e));
        return 0;
    }

    *STREAM.lock().unwrap() = Some(stream);
    *BOUND_DEVICE.lock().unwrap() = device_name.clone();
    SAMPLE_RATE.store(sample_rate, Ordering::SeqCst);
    CAPTURING.store(true, Ordering::SeqCst);

    // 发送线程：Fixed 20ms 批量推送，避免实时回调里做序列化
    let app_tx = app.clone();
    let acc_tx = acc.clone();
    thread::spawn(move || {
        let mut ticks: u32 = 0;
        while CAPTURING.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(20));
            let chunk = {
                let mut g = acc_tx.lock().unwrap();
                // 至少攒够 ~256 帧再发，避免碎包
                if g.len() < 256 {
                    continue;
                }
                let mut v = Vec::with_capacity(g.len());
                v.extend_from_slice(&g);
                g.clear();
                v
            };
            if chunk.is_empty() {
                continue;
            }
            let peak = chunk.iter().fold(0.0f32, |a, &s| a.max(s.abs()));
            LAST_PEAK_BITS.store(peak.to_bits(), Ordering::SeqCst);
            // 静音门控：全静音时不推送，前端分析链自然衰减到待机
            if peak < 0.0005 {
                continue;
            }
            SENT_FRAMES.fetch_add(chunk.len() as u32, Ordering::Relaxed);
            let _ = app_tx.emit("audio:pcm", &chunk);

            ticks += 1;
            if ticks % 250 == 0 {
                log(&format!(
                    "采集中: sent={} peak={:.4}",
                    SENT_FRAMES.load(Ordering::Relaxed),
                    f32::from_bits(LAST_PEAK_BITS.load(Ordering::SeqCst))
                ));
            }
        }
        log("音频发送线程退出");
    });

    log(&format!(
        "系统音频采集已启动: [{}] {}Hz {}ch 单声道下混 20ms 批量",
        device_name, sample_rate, channels
    ));
    sample_rate
}

/// 把交错多声道数据下混为单声道并追加到累积缓冲
fn push_mono<T, F>(acc: &Arc<Mutex<Vec<f32>>>, data: &[T], channels: usize, conv: F)
where
    F: Fn(T) -> f32,
    T: Copy,
{
    let ch = channels.max(1);
    let mut g = match acc.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if ch == 1 {
        g.extend(data.iter().map(|&s| conv(s)));
    } else {
        let inv = 1.0 / ch as f32;
        for frame in data.chunks(ch) {
            let mut sum = 0.0f32;
            for &s in frame {
                sum += conv(s);
            }
            g.push(sum * inv);
        }
    }
    // 防止发送线程卡住导致无限增长：最多保留 2 秒
    let cap = 96_000usize;
    if g.len() > cap {
        let drop_n = g.len() - cap / 2;
        g.drain(0..drop_n);
    }
}

pub fn stop_capture() {
    CAPTURING.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = STREAM.lock() {
        if let Some(s) = guard.take() {
            let _ = s.pause();
        }
    }
    log("系统音频采集已停止");
}

pub fn is_capturing() -> bool {
    CAPTURING.load(Ordering::SeqCst)
}

/// 重新绑定当前默认输出设备。
/// 系统在运行中切换了播放设备（插耳机、切 HDMI、外接声卡）时，
/// cpal 的旧 loopback 流仍绑在原端点上，会一直收不到数据（界面表现为「没连上」）。
/// 这里彻底停掉旧流再按新的默认设备重建。
pub fn restart_capture(app: AppHandle) -> u32 {
    log(&format!("重新连接音频（原设备: {}）", bound_device()));
    stop_capture();
    // 给 WASAPI 一点时间释放旧端点，否则可能立刻又绑回同一个失效设备
    thread::sleep(Duration::from_millis(400));
    SENT_FRAMES.store(0, Ordering::Relaxed);
    LAST_PEAK_BITS.store(0, Ordering::Relaxed);
    start_capture(app)
}

pub fn bound_device() -> String {
    BOUND_DEVICE.lock().map(|s| s.clone()).unwrap_or_default()
}
