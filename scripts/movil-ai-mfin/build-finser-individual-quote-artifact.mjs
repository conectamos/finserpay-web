import {createHash} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import ts from 'typescript'

export const officialQuoteRevision='528f0e2fc0b90843064a53a25ce8c27c0cc7276b'
// SHA-256 of the reviewed source with LF normalization (portable checkout).
const reviewed={
  'credit-factory':'f63b13f639bfd4d253087f1d72e6f75ef63adbf61556e0958ced1ba30e197b5b',
  'credit-amortization':'0909914f1b58dea36359ee004f5240c9335767088adc8e87e00db21d1e5146f3',
  'credit-policy-financial-settings':'0ae78b93693a71ed703909faea2955ff0e2607a3e722067dcc5a0815600ebd18',
  'credit-current-origination-terms':'e8f534589515dfb13464c4ec0d8237dcb380dfbd431af6a42e697a5da34d010c',
  'datacredito/policy':'15b94b1566ccf4c7d19df3af5d70f3245987f3f3c72217af55162521ffa82fb8',
  'payment-methods':'39f5f380e6702eb9627a21a95db6b293812d0f25271c36af7522b7e92cd1ba1b',
  'colombia-date':'344198a8247b95b7d09651c95ddd21a5cdd7b08804a9b30c13fafb89ea4222b0',
}
const engineExports={
  'credit-factory':['resolveCreditEquipmentPlatform','resolveRequiredInitialPaymentByPlatform','resolveEffectiveDataCreditoFinancingLimit','getDefaultFirstPaymentDate','validateIphoneInstallmentLimit'],
  'credit-amortization':['calculateFrenchAmortization'],
  'credit-policy-financial-settings':['resolveCreditPolicyFinancialSettings'],
  'credit-current-origination-terms':['hasCurrentCreditOriginationTerms'],
  'datacredito/policy':['resolveDataCreditoOfferFinancingTerms','parseDataCreditoPolicyFinancialSettings'],
}
const sha=value=>createHash('sha256').update(value).digest('hex')

/** Build standalone reviewed host exports; no external require, filesystem or network at runtime. */
export function buildOfficialIndividualQuoteArtifact(sourceRoot){
  const modules=[]
  const policySnapshot=resolve(sourceRoot,'scripts/movil-ai-mfin/accredited/528f0e2/datacredito-policy.ts.txt')
  for(const [name,expected] of Object.entries(reviewed)){
    // The live risk-policy module can evolve independently of the accredited
    // quote engine. Keep its reviewed source byte-for-byte, with the original
    // digest and compiler filename. A historical source root has no snapshot.
    const sourcePath=name==='datacredito/policy'&&existsSync(policySnapshot)?policySnapshot:resolve(sourceRoot,'lib',name+'.ts')
    const source=readFileSync(sourcePath,'utf8').replace(/\r\n/g,'\n')
    if(sha(source)!==expected)throw Error('El módulo oficial no corresponde a la revisión acreditada: '+name)
    const compiled=ts.transpileModule(source,{fileName:name+'.ts',reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}})
    if(compiled.diagnostics?.some(item=>item.category===ts.DiagnosticCategory.Error))throw Error('Módulo oficial no compilable: '+name)
    for(const match of compiled.outputText.matchAll(/require\(["']([^"']+)["']\)/g)){
      if(!match[1].startsWith('@/lib/')||!Object.hasOwn(reviewed,match[1].slice(6)))throw Error('Importación oficial no acreditada: '+match[1])
    }
    modules.push(JSON.stringify('@/lib/'+name)+':function(exports,require,module){\n'+compiled.outputText+'\n}')
  }
  const exports=Object.entries(engineExports).flatMap(([module,names])=>names.map(name=>`${JSON.stringify(name)}:load(${JSON.stringify('@/lib/'+module)})[${JSON.stringify(name)}]`))
  return Buffer.from(`"use strict";\nconst modules={${modules.join(',\n')}};\nconst loaded=Object.create(null);\nfunction load(name){if(!Object.hasOwn(modules,name))throw Error('Unaccredited source import');if(loaded[name])return loaded[name].exports;const m={exports:{}};loaded[name]=m;modules[name](m.exports,load,m);return m.exports;}\nmodule.exports={sourceRevision:${JSON.stringify(officialQuoteRevision)},engine:Object.freeze({${exports.join(',\n')}})};\n`)
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const args=process.argv.slice(2)
  if(args.length!==4||args[0]!=='--source-root'||args[2]!=='--output'||!args[3].endsWith('.cjs'))throw Error('Se requieren --source-root <copia oficial> --output <nuevo .cjs>')
  const artifact=buildOfficialIndividualQuoteArtifact(args[1]);writeFileSync(resolve(args[3]),artifact,{flag:'wx'})
  console.log(JSON.stringify({sourceRevision:officialQuoteRevision,artifactSha256:sha(artifact),bytes:artifact.byteLength}))
}
