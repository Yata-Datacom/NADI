# -*- mode: python ; coding: utf-8 -*-
# NADI — Network Automation Deployment Tool
# 基于 DHCP option 66/67 的交换机批量自动化开局（onefile, 无控制台）

a = Analysis(
    ['nadi.py'],
    pathex=[],
    binaries=[],
    datas=[('templates/access-switch.cfg', 'templates'),
           ('assets/nadi.ico', 'assets'),
           ('assets/nadi_logo.png', 'assets')],
    hiddenimports=['openpyxl'],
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
    a.binaries,
    a.datas,
    [],
    name='NADI 2.0',
    icon='assets/nadi.ico',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
