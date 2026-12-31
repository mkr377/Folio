from pathlib import Path
import os
import secrets
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parent.parent
SDK = Path(os.environ.get("ANDROID_SDK", r"D:\AndroidSdk"))
JAVA_HOME = Path(os.environ.get("JAVA_HOME", r"D:\DevTools\jdk-17"))
JAVA = JAVA_HOME / "bin"

BT = sorted(
    (SDK / "build-tools").iterdir(),
    key=lambda p: [int(x) if x.isdigit() else 0 for x in p.name.split(".")],
)[-1]
PLATFORM = (
    sorted(
        (SDK / "platforms").glob("android-*"),
        key=lambda p: int(p.name.split("-")[-1]),
    )[-1]
    / "android.jar"
)


def run(args, **kw):
    r = subprocess.run([str(x) for x in args], cwd=ROOT, capture_output=True, **kw)
    if r.returncode:
        sys.stderr.write(r.stdout.decode("utf-8", "replace"))
        sys.stderr.write(r.stderr.decode("utf-8", "replace"))
        raise SystemExit(r.returncode)
    return r.stdout.decode("utf-8", "replace")


def signing():
    secret = ROOT / "tools" / "signing.local"
    key = ROOT / "tools" / "folio-local.jks"
    if not secret.exists():
        secret.write_text(secrets.token_urlsafe(32), encoding="ascii")
    env = os.environ.copy()
    env["FOLIO_SIGN_PASSWORD"] = secret.read_text(encoding="ascii").strip()
    if not key.exists():
        run(
            [
                JAVA / "keytool.exe",
                "-genkeypair",
                "-keystore",
                key,
                "-storepass:env",
                "FOLIO_SIGN_PASSWORD",
                "-keypass:env",
                "FOLIO_SIGN_PASSWORD",
                "-alias",
                "folio",
                "-keyalg",
                "RSA",
                "-keysize",
                "2048",
                "-validity",
                "10000",
                "-dname",
                "CN=Folio Local Build",
            ],
            env=env,
        )
    return key, env


def build():
    work = (ROOT / "build" / "app").resolve()
    if work.exists():
        shutil.rmtree(work)
    for d in ("gen", "classes", "dex"):
        (work / d).mkdir(parents=True, exist_ok=True)

    key, env = signing()

    run([BT / "aapt2.exe", "compile", "--dir", ROOT / "res", "-o", work / "res.zip"])
    run(
        [
            BT / "aapt2.exe",
            "link",
            "-o",
            work / "base.apk",
            "-I",
            PLATFORM,
            "--manifest",
            ROOT / "AndroidManifest.xml",
            "-R",
            work / "res.zip",
            "-A",
            ROOT / "assets",
            "--java",
            work / "gen",
            "--min-sdk-version",
            "26",
            "--target-sdk-version",
            "35",
            "--auto-add-overlay",
        ]
    )

    sources = list((ROOT / "src").rglob("*.java")) + list((work / "gen").rglob("*.java"))
    args_file = work / "javac.args"
    args_file.write_text(
        "\n".join('"' + str(p).replace("\\", "/") + '"' for p in sources),
        encoding="utf-8",
    )

    run(
        [
            JAVA / "javac.exe",
            "-encoding",
            "UTF-8",
            "-source",
            "17",
            "-target",
            "17",
            "-cp",
            str(PLATFORM),
            "-d",
            work / "classes",
            "@" + str(args_file),
        ]
    )
    run([JAVA / "jar.exe", "cf", work / "classes.jar", "-C", work / "classes", "."])
    run(
        [
            JAVA / "java.exe",
            "-cp",
            BT / "lib" / "d8.jar",
            "com.android.tools.r8.D8",
            "--lib",
            PLATFORM,
            "--min-api",
            "26",
            "--release",
            "--output",
            work / "dex",
            work / "classes.jar",
        ]
    )

    with zipfile.ZipFile(work / "base.apk") as src, zipfile.ZipFile(
        work / "packed.apk", "w"
    ) as dst:
        for info in src.infolist():
            dst.writestr(info, src.read(info.filename))
        for dex in sorted((work / "dex").glob("classes*.dex")):
            dst.write(dex, dex.name, compress_type=zipfile.ZIP_DEFLATED)

    run([BT / "zipalign.exe", "-f", "-p", "4", work / "packed.apk", work / "aligned.apk"])

    version = ET.parse(ROOT / "AndroidManifest.xml").getroot().get(
        "{http://schemas.android.com/apk/res/android}versionName"
    )
    out = ROOT / "dist" / f"folio-{version}.apk"
    out.parent.mkdir(parents=True, exist_ok=True)
    run(
        [
            JAVA / "java.exe",
            "-jar",
            BT / "lib" / "apksigner.jar",
            "sign",
            "--ks",
            key,
            "--ks-key-alias",
            "folio",
            "--ks-pass",
            "env:FOLIO_SIGN_PASSWORD",
            "--key-pass",
            "env:FOLIO_SIGN_PASSWORD",
            "--out",
            out,
            work / "aligned.apk",
        ],
        env=env,
    )
    verify = run([JAVA / "java.exe", "-jar", BT / "lib" / "apksigner.jar", "verify", "--verbose", out])
    if "Verified using v2 scheme (APK Signature Scheme v2): true" not in verify:
        raise SystemExit("APK v2 signature verification failed")
    run([BT / "zipalign.exe", "-c", "-p", "4", out])
    print(f"APK VERIFIED {out} bytes={out.stat().st_size}")


if __name__ == "__main__":
    build()
