#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const extDir = path.join(rootDir, 'vscode-extension');
const extDistDir = path.join(extDir, 'dist');
const distDir = path.join(rootDir, 'dist');
const docsDir = path.join(rootDir, 'docs');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 9 });
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5921, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5921, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function escapeXml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function collectJsFiles(dir, basePrefix) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = `${basePrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...collectJsFiles(abs, rel));
    } else if (entry.name.endsWith('.js')) {
      out.push({ name: rel, data: fs.readFileSync(abs) });
    }
  }
  return out;
}

// 1. Clean & compile vscode-extension -> vscode-extension/dist/*.js
fs.rmSync(extDistDir, { recursive: true, force: true });
const tscBin = path.join(
  rootDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
);

const tscRes = spawnSync(tscBin, ['-p', path.join(extDir, 'tsconfig.json')], {
  encoding: 'utf8',
  shell: process.platform === 'win32',
});
if (tscRes.status !== 0) {
  console.error('Error compilando vscode-extension:');
  console.error(tscRes.stdout || tscRes.stderr);
  process.exit(1);
}

// 2. Build VSIX archive
const extPkg = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf8'));

const contentTypesXml = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".png" ContentType="image/png"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
  <Default Extension=".txt" ContentType="text/plain"/>
</Types>
`;

const tags = (extPkg.keywords ?? []).join(',');
const categories = (extPkg.categories ?? ['Other']).join(',');
const repoUrl = extPkg.repository?.url ?? '';
const iconRelPath = typeof extPkg.icon === 'string' && extPkg.icon.trim() ? extPkg.icon.trim() : null;
const iconDiskPath = iconRelPath ? path.join(extDir, iconRelPath) : null;
const hasIcon = Boolean(iconDiskPath && fs.existsSync(iconDiskPath));
const iconZipPath = hasIcon ? `extension/${iconRelPath.replace(/\\/g, '/')}` : null;

const manifestXml = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${escapeXml(extPkg.name)}" Version="${escapeXml(extPkg.version)}" Publisher="${escapeXml(extPkg.publisher)}"/>
    <DisplayName>${escapeXml(extPkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${escapeXml(extPkg.description)}</Description>
    <Tags>${escapeXml(tags)}</Tags>
    <Categories>${escapeXml(categories)}</Categories>${
      iconZipPath ? `\n    <Icon>${escapeXml(iconZipPath)}</Icon>` : ''
    }
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.85.0"/>
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${escapeXml(repoUrl)}"/>
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/>${
      iconZipPath
        ? `\n    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="${escapeXml(iconZipPath)}" Addressable="true"/>`
        : ''
    }
  </Assets>
</PackageManifest>
`;

const entries = [
  { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
  { name: 'extension.vsixmanifest', data: Buffer.from(manifestXml, 'utf8') },
  { name: 'extension/package.json', data: fs.readFileSync(path.join(extDir, 'package.json')) },
  { name: 'extension/README.md', data: fs.readFileSync(path.join(extDir, 'README.md')) },
  { name: 'extension/LICENSE', data: fs.readFileSync(path.join(extDir, 'LICENSE')) },
  ...(hasIcon && iconZipPath && iconDiskPath
    ? [{ name: iconZipPath, data: fs.readFileSync(iconDiskPath) }]
    : []),
  ...collectJsFiles(extDistDir, 'extension/dist'),
];

const vsixBuffer = createZipBuffer(entries);
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(path.join(distDir, 'auto-openapi-vscode.vsix'), vsixBuffer);

if (fs.existsSync(docsDir)) {
  fs.writeFileSync(path.join(docsDir, 'auto-openapi-vscode.vsix'), vsixBuffer);
}

const kb = (vsixBuffer.length / 1024).toFixed(1);
console.log(`[build-vsix] OK: dist/auto-openapi-vscode.vsix (${kb} KB)`);
