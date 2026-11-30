// WASAPI 系统音频回环采集。
// cpal 的 WASAPI host 有个特性：把 eRender（输出）设备当输入设备用，
// 会自动开启 loopback 模式，直接拿到系统正在播放的混合音频。
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, Stream, StreamConfig};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

static CAPTURING: AtomicBool = AtomicBool::new(false);
static STREAM: Mutex<Option<Stream>> = Mutex::new(None);

pub fn start_capture(app: AppHandle) -> bool {
    if CAPTURING.load(Ordering::SeqCst) {
        return true;
    }
    let host = cpal::default_host();
    // 关键：用输出设备作为输入源 → WASAPI 自动 loopback
    let Some(device) = host.default_output_device() else {
        eprintln!("[MusicAni] 未找到系统输出设备");
        return false;
    };
    let config = match device.default_output_config() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[MusicAni] 读取输出设备配置失败: {}", e);
            return false;
        }
    };
    let sample_rate = config.sample_rate().0;
    let channels = config.channels() as usize;
    let sc = StreamConfig {
        channels: config.channels(),
        sample_rate: config.sample_rate(),
        buffer_size: cpal::BufferSize::Default,
    };
    let format = config.sample_format();
    let err_fn = |e| eprintln!("[MusicAni] 音频采集错误: {}", e);

    let build = || -> Result<Stream, cpal::BuildStreamError> {
        match format {
            SampleFormat::F32 => device.build_input_stream(
                &sc,
                move |data: &[f32], _| emit_samples(&app, data),
                err_fn,
                None,
            ),
            SampleFormat::I16 => device.build_input_stream(
                &sc,
                move |data: &[i16], _| {
                    let f: Vec<f32> = data.iter().map(|&s| f32::from_sample(s)).collect();
                    emit_samples(&app, &f);
                },
                err_fn,
                None,
            ),
            SampleFormat::U16 => device.build_input_stream(
                &sc,
                move |data: &[u16], _| {
                    let f: Vec<f32> = data.iter().map(|&s| f32::from_sample(s)).collect();
                    emit_samples(&app, &f);
                },
                err_fn,
                None,
            ),
            _ => device.build_input_stream(
                &sc,
                move |data: &[i8], _| {
                    let f: Vec<f32> = data.iter().map(|&s| f32::from_sample(s)).collect();
                    emit_samples(&app, &f);
                },
                err_fn,
                None,
            ),
        }
    };

    let stream = match build() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[MusicAni] 建立音频采集流失败: {}", e);
            return false;
        }
    };
    if let Err(e) = stream.play() {
        eprintln!("[MusicAni] 启动音频采集失败: {}", e);
        return false;
    }
    *STREAM.lock().unwrap() = Some(stream);
    CAPTURING.store(true, Ordering::SeqCst);
    println!("[MusicAni] 系统音频采集已启动: {}Hz {}ch", sample_rate, channels);
    true
}

fn emit_samples<R: tauri::Runtime>(app: &AppHandle<R>, data: &[f32]) {
    // 降采样到 ~24kHz 以控制 IPC 数据量：分析链最高用到 14kHz，
    // 24kHz 采样率（Nyquist 12kHz）略低，故默认直传；此处仅做发光度门控避免静音时刷屏。
    let mut peak = 0.0f32;
    for &s in data {
        let a = s.abs();
        if a > peak { peak = a; }
    }
    if peak < 0.0003 { return; }
    let _ = app.emit("audio:pcm", data);
}

pub fn stop_capture() {
    CAPTURING.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = STREAM.lock() {
        if let Some(s) = guard.take() {
            let _ = s.pause();
        }
    }
}

pub fn is_capturing() -> bool {
    CAPTURING.load(Ordering::SeqCst)
}
