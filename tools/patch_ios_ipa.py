#!/usr/bin/env python3
"""
在 Windows 上 1 秒热更新 Folio iOS 无签名 IPA（无需 Mac / 无需重跑 GitHub Actions）。

适用范围：
- 所有前端改动（assets/web/**：阅读器、EPUB/MOBI 解析、书源、Z-Library、百度网盘同步、UI 样式等）
- 只要未改动 ios/Folio/Sources/*.swift 原生代码，直接运行本脚本即可秒出新版 IPA。

用法：
  python tools/patch_ios_ipa.py
  python tools/patch_ios_ipa.py --base dist/Folio-ios-base.ipa --out dist/Folio-1.0.0-unsigned.ipa
"""

import argparse
import os
import stat
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "assets" / "web"
DEFAULT_BASE = ROOT / "dist" / "Folio-ios-base.ipa"
DEFAULT_OUT = ROOT / "dist" / "Folio-1.0.0-unsigned.ipa"


def patch_ipa(base_ipa: Path, web_dir: Path, out_ipa: Path) -> None:
    if not base_ipa.exists():
        raise FileNotFoundError(f"未找到基础 IPA 底包：{base_ipa}\n可先运行：gh release download ios-latest --repo mkr377/Folio --dir dist")
    if not (web_dir / "index.html").exists():
        raise FileNotFoundError(f"未找到前端目录：{web_dir}")

    out_ipa.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out_ipa.with_suffix(".ipa.tmp")

    app_prefix = None
    preserved_count = 0
    web_count = 0

    with zipfile.ZipFile(base_ipa, "r") as zin:
        for info in zin.infolist():
            parts = info.filename.split("/")
            if len(parts) >= 2 and parts[0] == "Payload" and parts[1].endswith(".app"):
                app_prefix = f"Payload/{parts[1]}/"
                break
        if not app_prefix:
            raise RuntimeError("基础 IPA 中未找到 Payload/*.app 目录")

        web_prefix = app_prefix + "web/"
        sig_prefix = app_prefix + "_CodeSignature/"

        with zipfile.ZipFile(tmp_out, "w", compression=zipfile.ZIP_DEFLATED) as zout:
            # 1. 原样保留原生二进制、Info.plist、Assets.car、权限位（尤其是 Payload/Folio.app/Folio 的 +x）
            for info in zin.infolist():
                name = info.filename
                if name.startswith(web_prefix) or name == web_prefix.rstrip("/"):
                    continue
                if name.startswith(sig_prefix) or name == sig_prefix.rstrip("/"):
                    continue
                data = zin.read(name)
                new_info = zipfile.ZipInfo(filename=name, date_time=info.date_time)
                new_info.compress_type = info.compress_type
                new_info.create_system = info.create_system
                new_info.external_attr = info.external_attr
                new_info.flag_bits = info.flag_bits
                zout.writestr(new_info, data)
                preserved_count += 1

            # 2. 注入本地最新 assets/web/**
            for dirpath, _, filenames in os.walk(web_dir):
                for fn in sorted(filenames):
                    full = Path(dirpath) / fn
                    rel = full.relative_to(web_dir).as_posix()
                    arcname = web_prefix + rel
                    zi = zipfile.ZipInfo(filename=arcname)
                    zi.compress_type = zipfile.ZIP_DEFLATED
                    zi.create_system = 3  # Unix
                    zi.external_attr = (stat.S_IFREG | 0o644) << 16
                    zout.writestr(zi, full.read_bytes())
                    web_count += 1

    os.replace(tmp_out, out_ipa)
    print(f"OK: {out_ipa} ({out_ipa.stat().st_size / 1024:.1f} KB)")
    print(f"    保留原生条目: {preserved_count} 个 | 写入最新前端资源: {web_count} 个")


def main() -> int:
    parser = argparse.ArgumentParser(description="在 Windows 上热替换 Folio iOS 无签名 IPA 的前端资源")
    parser.add_argument("--base", type=Path, default=DEFAULT_BASE, help="GitHub 编译产出的基础 IPA 路径")
    parser.add_argument("--web", type=Path, default=WEB_DIR, help="本地前端目录（默认 assets/web）")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="输出的新 IPA 路径")
    args = parser.parse_args()
    patch_ipa(args.base, args.web, args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
