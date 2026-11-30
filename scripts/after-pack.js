/**
 * electron-builder 打包后处理：裁剪用不到的 Chromium 语言包。
 *
 * Electron 默认把 55 种语言的 .pak 全部打进安装包（约 49 MB），
 * 对桌面宠物场景来说只需保留中英文即可，可省下约 46 MB。
 * 每个构建目标（nsis / portable）都会调用一次，脚本需幂等。
 */
const fs = require('fs');
const path = require('path');

const KEEP = new Set(['en-US.pak', 'zh-CN.pak', 'zh-TW.pak']);

module.exports = async function afterPack(context) {
  const outDir = context && context.appOutDir;
  if (!outDir) return;

  const localesDir = path.join(outDir, 'locales');
  if (!fs.existsSync(localesDir)) return;

  let removed = 0;
  let freed = 0;
  for (const name of fs.readdirSync(localesDir)) {
    if (KEEP.has(name)) continue;
    const file = path.join(localesDir, name);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || !name.endsWith('.pak')) continue;
      freed += stat.size;
      fs.unlinkSync(file);
      removed++;
    } catch (err) {
      console.warn('[afterPack] 无法裁剪语言包:', name, err.message);
    }
  }
  console.log(`[afterPack] 已裁剪 ${removed} 个语言包，节省 ${(freed / 1048576).toFixed(1)} MB`);
};
