import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  extractD1SizeBytesFromInfo,
  measureD1Capacity,
  parseArgs,
  parseBytesValue
} from './measure-d1-capacity.mjs'
import { writeJson } from './test-output.mjs'

{
  assert.equal(parseBytesValue('492mb'), 492000000)
  assert.equal(parseBytesValue('1.5 GiB'), 1610612736)
  assert.equal(parseBytesValue(123), 123)
  assert.equal(parseBytesValue('not-a-size'), null)
}

{
  const extracted = extractD1SizeBytesFromInfo({
    name: 'huyvan-analytics-db',
    database_size_bytes: 492000000,
    state: 'ok'
  })

  assert.equal(extracted.size_bytes, 492000000)
  assert.equal(extracted.size_source_path, 'database_size_bytes')
}

{
  const extracted = extractD1SizeBytesFromInfo({
    database: {
      name: 'huyvan-analytics-db',
      file_size: '492 MB'
    }
  })

  assert.equal(extracted.size_bytes, 492000000)
  assert.equal(extracted.size_source_path, 'database.file_size')
}

{
  const extracted = extractD1SizeBytesFromInfo({
    result: [
      {
        uuid: 'db',
        dbSize: '0.5 GB'
      }
    ]
  })

  assert.equal(extracted.size_bytes, 500000000)
  assert.equal(extracted.size_source_path, 'result[0].dbSize')
}

{
  const temp = mkdtempSync(join(tmpdir(), 'd1-capacity-measure-'))
  const profilesPath = join(temp, 'profiles.local.json')
  const configPath = join(temp, 'wrangler.toml')
  const infoPath = join(temp, 'd1-info.json')
  const artifactDir = join(temp, 'artifacts')
  writeFileSync(profilesPath, JSON.stringify({
    'DuAn_shophuyvan-analytics': {
      cf_api_token: 'fake-token-for-offline-test',
      cf_account_id: 'efe50fab1dd644088d681fb14a4838ae'
    }
  }), 'utf8')
  writeFileSync(configPath, 'name = "huyvan-worker-api"\n', 'utf8')
  writeFileSync(infoPath, JSON.stringify({
    name: 'huyvan-analytics-db',
    database_size_bytes: 455000000
  }), 'utf8')

  const report = await measureD1Capacity(parseArgs([
    '--profile-path', profilesPath,
    '--config', configPath,
    '--info-json-file', infoPath,
    '--artifact-dir', artifactDir,
    '--no-monitor-push'
  ]))

  assert.equal(report.ok, true)
  assert.equal(report.database, 'huyvan-analytics-db')
  assert.equal(report.size_bytes, 455000000)
  assert.equal(report.alert_level, 'critical')
  assert.equal(report.monitor_push.status, 'skipped')
  assert.match(report.artifact_path, /d1-capacity-/)
}

writeJson({
  ok: true,
  cases: [
    'parses_decimal_and_binary_size_strings',
    'extracts_common_wrangler_size_shapes',
    'builds_offline_report_from_captured_info_json'
  ]
})
