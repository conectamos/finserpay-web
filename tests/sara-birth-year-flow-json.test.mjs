import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'

test('Sara collects just the four-digit birth year in a single static WhatsApp screen',()=>{
  const flow=JSON.parse(readFileSync(new URL('../docs/integrations/sara-birth-year/flow.json',import.meta.url),'utf8'))
  assert.deepEqual(Object.keys(flow).sort(),['screens','version'])
  assert.equal(flow.version,'7.3')
  assert.equal(flow.screens.length,1)
  const [screen]=flow.screens
  assert.equal(screen.id,'SARA_YEAR')
  assert.equal(screen.terminal,true)
  assert.deepEqual(screen.sensitive,['birth_year'])
  assert.equal(screen.layout.type,'SingleColumnLayout')
  assert.equal(screen.layout.children.length,1)
  const [form]=screen.layout.children
  assert.equal(form.type,'Form')
  assert.deepEqual(form.children.map(c=>c.type),['TextHeading','TextInput','TextBody','TextBody','TextCaption','Footer'])
  const [,year,scope,logout,fallback,submit]=form.children
  assert.equal(year.name,'birth_year')
  assert.equal(year['input-type'],'number')
  assert.equal(year.required,true)
  assert.match(year['helper-text'],/4 dígitos/)
  // The static screen checks format. FINSER checks the current year and identity.
  const pattern=new RegExp(year.pattern)
  for(const value of ['1900','1990','2000'])assert.match(value,pattern)
  for(const value of ['','1899','0000','123','19000','19ab',' 2000'])assert.doesNotMatch(value,pattern)
  assert.match(scope.text,/este WhatsApp.*60 días/)
  assert.match(logout.text,/Cerrar sesión/i)
  assert.match(fallback.text,/año por el chat/)
  assert.deepEqual(submit['on-click-action'],{name:'complete',payload:{birth_year:'${form.birth_year}'}})
})
