#!/usr/bin/env python3
"""Extract bounded protocol evidence without executing the supplied application."""
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
XAPK_SHA = '9356bb7415f459a147797bd5a800d38d71773a4dbccaa09b9474ca466e80f292'
APK_SHA = '65abef3439c2a1d15790aff8f6894bdf41e97201385604f8ecd9e8d8d1243717'
SOURCES = {
    'config': ('assets/www/en/configs/prod/config.js', [
        ('endpoints', "  webAppBaseUrl:", '  amplify:')]),
    'main': ('assets/www/en/main-SMF5CJRG.js', [
        ('pkce', 'scope=`home.user offline_access`;async signIn()', 'addRefreshToken='),
        ('homes', 'getHomeIds(){', 'loadTokenAsJson(){'),
        ('api-base', 'tgaApiBaseUrl=`${T$19.tgaApiEndpoint}/v2`;', 'buildHemsHomeUrl('),
        ('classic', 'loadHomeState(){return this.httpClient.get', 'static ɵfac='),
        ('line-x', 'loadAllRooms(){return this.httpClient.get(this.apiMeta.buildHopsHomeUrl', 'static ɵfac='),
        ('celsius', 'convertToTemperatureApi(t){', 'static ɵfac='),
        ('generation', 'let r=e.generation===`LINE_X`;', 'this.analyticsService.setHomeGeneration'),
        ('headers', 'var wf=(t,e)=>', 'var eg=')])
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def extract(path):
    raw = Path(path).read_bytes()
    if sha(raw) != XAPK_SHA:
        raise ValueError('XAPK identity mismatch: review anchors for the new version first')
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        apk_raw = archive.read('com.tado.apk')
        try:
            manifest = json.loads(archive.read('manifest.json'))
        except (json.JSONDecodeError, KeyError) as error:
            raise ValueError('Missing or invalid XAPK manifest') from error
    if sha(apk_raw) != APK_SHA:
        raise ValueError('Base APK identity mismatch')
    evidence = {'authority': 'shipped-artifact-static-text', 'executed': False,
                'xapkSha256': sha(raw), 'apkSha256': sha(apk_raw),
                'package': manifest['package_name'], 'version': manifest['version_name'],
                'rea': {
                    'xapkExtraction': 'ev_800f716905533a72dadb87caccd34c07674dd850abab401bd119234e23b82f23',
                    'apkExtraction': 'ev_a4150bf101f21831e79051e9d1397c731b06291f6c86c11519e7e3c4058de447',
                    'javascriptAnalysis': 'ev_defac35395fad33bcfd2835614baa649deb5f2a492950e3a453cedaf52178cf4',
                    'coverage': 'partial: two selected sources, semantic graph capped; snippets below are separately extracted inert text'},
                'sources': {}, 'excerpts': {}}
    with zipfile.ZipFile(io.BytesIO(apk_raw)) as apk:
        for key, (member, anchors) in SOURCES.items():
            data = apk.read(member)
            text = data.decode('utf-8')
            evidence['sources'][key] = {'member': member, 'sha256': sha(data)}
            for name, start_anchor, end_anchor in anchors:
                start = text.index(start_anchor)
                end = text.index(end_anchor, start + len(start_anchor))
                evidence['excerpts'][name] = {
                    'source': key, 'startCharacter': start, 'endCharacter': end,
                    'offsetUnit': 'Unicode code points, zero-based, end exclusive',
                    'text': text[start:end]}
    target = ROOT / 'docs/evidence/source-excerpts.json'
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(evidence, indent=2, ensure_ascii=False) + '\n')
    print(f'{target}: {len(evidence["excerpts"])} excerpts')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: extract-evidence.py /path/to/tado.xapk')
    try:
        extract(sys.argv[1])
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
        sys.exit(f'Evidence extraction failed: {error}')
