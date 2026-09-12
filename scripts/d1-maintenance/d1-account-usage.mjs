import fs from 'node:fs'

const PROFILE_NAME = 'DuAn_shophuyvan-analytics'
const DATABASES = [
  ['MAIN', '43063e62-f7f6-441a-80f9-c9d154ce75c2'],
  ['ADS', '50c77c4f-2be5-4164-9d74-15b2a2c784cf'],
  ['REVIEW', '2fed30c0-b1fd-4982-bec8-7b57cb0d6f17'],
  ['LOG', 'c5c7c930-f562-4f8a-83b7-9f68aef2034a']
]

const requestedDate = process.argv.find(arg => /^\d{4}-\d{2}-\d{2}$/.test(arg))
const date = requestedDate || new Date().toISOString().slice(0, 10)
const profiles = JSON.parse(fs.readFileSync(new URL('../../profiles.local.json', import.meta.url), 'utf8'))
const profile = profiles[PROFILE_NAME]
if (!profile?.cf_api_token || !profile?.cf_account_id) throw new Error(`Missing Cloudflare profile: ${PROFILE_NAME}`)

const query = `query($accountTag:String!,$db:String!,$date:Date!){viewer{accounts(filter:{accountTag:$accountTag}){d1AnalyticsAdaptiveGroups(filter:{databaseId:$db,date_geq:$date},limit:100,orderBy:[datetimeHour_ASC]){dimensions{databaseId datetimeHour} sum{readQueries writeQueries rowsRead rowsWritten queryBatchResponseBytes}}}}}`

async function readDatabase(name, databaseId) {
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${profile.cf_api_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables: { accountTag: profile.cf_account_id, db: databaseId, date } })
  })
  const body = await response.json()
  if (!response.ok || body.errors?.length) throw new Error(`${name}: ${JSON.stringify(body.errors || body)}`)
  const rows = body?.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups || []
  const total = rows.reduce((acc, row) => {
    acc.readQueries += Number(row.sum?.readQueries || 0)
    acc.writeQueries += Number(row.sum?.writeQueries || 0)
    acc.rowsRead += Number(row.sum?.rowsRead || 0)
    acc.rowsWritten += Number(row.sum?.rowsWritten || 0)
    acc.responseBytes += Number(row.sum?.queryBatchResponseBytes || 0)
    return acc
  }, { readQueries: 0, writeQueries: 0, rowsRead: 0, rowsWritten: 0, responseBytes: 0 })
  return { name, databaseId, ...total }
}

const databases = []
for (const [name, databaseId] of DATABASES) databases.push(await readDatabase(name, databaseId))
const totals = databases.reduce((acc, db) => {
  acc.readQueries += db.readQueries
  acc.writeQueries += db.writeQueries
  acc.rowsRead += db.rowsRead
  acc.rowsWritten += db.rowsWritten
  acc.responseBytes += db.responseBytes
  return acc
}, { readQueries: 0, writeQueries: 0, rowsRead: 0, rowsWritten: 0, responseBytes: 0 })

console.log(JSON.stringify({ at: new Date().toISOString(), date, totals, databases }, null, 2))