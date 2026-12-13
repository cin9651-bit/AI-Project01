# -*- mode: python ; coding: utf-8 -*-


a = Analysis(
    ['/Users/victor/Downloads/AI Project01/資料夾自動整理/資料夾自動整理.py'],
    pathex=[],
    binaries=[],
    datas=[('/Users/victor/Downloads/AI Project01/資料夾自動整理/rules.json', '.')],
    hiddenimports=[],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='資料夾自動整理',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name='資料夾自動整理',
)
app = BUNDLE(
    coll,
    name='資料夾自動整理.app',
    icon=None,
    bundle_identifier=None,
)
