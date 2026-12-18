'use strict';
// electron-builder afterPack hook: set the icon and version details of
// Hajjaj.exe with resedit (pure JavaScript), so Windows builds made on Linux
// don't need Wine. electron-builder's own exe editing is turned off
// (win.signAndEditExecutable = false).
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const PE = await import('pe-library');
  const ResEdit = await import('resedit');

  const info = context.packager.appInfo;
  const exePath = path.join(context.appOutDir, `${info.productFilename}.exe`);
  const icoPath = path.join(context.packager.projectDir, 'build', 'icon.ico');

  const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = PE.NtExecutableResource.from(exe);

  // Icon: replace Electron's icon group in place.
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const target = groups[0] || { id: 1, lang: 1033 };
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries, target.id, target.lang, iconFile.icons.map((i) => i.data),
  );

  // Version details shown in Explorer, Task Manager and the firewall prompt.
  const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (vi) {
    const [major, minor, patch] = info.version.split('.').map((n) => parseInt(n, 10) || 0);
    vi.setFileVersion(major, minor, patch, 0);
    vi.setProductVersion(major, minor, patch, 0);
    const langs = vi.getAllLanguagesForStringValues();
    for (const lang of langs.length ? langs : [{ lang: 1033, codepage: 1200 }]) {
      vi.setStringValues(lang, {
        ProductName: info.productName,
        FileDescription: info.productName,
        CompanyName: 'Hajjaj Digital Solutions',
        LegalCopyright: `© ${new Date().getFullYear()} Hajjaj Digital Solutions`,
        OriginalFilename: `${info.productFilename}.exe`,
        InternalName: info.productFilename,
        FileVersion: info.version,
        ProductVersion: info.version,
      });
    }
    vi.outputToResourceEntries(res.entries);
  }

  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`  • set icon and version info  file=${path.basename(exePath)}`);
};
