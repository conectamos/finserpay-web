import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const target=new URL('./holder-record-review.cjs',import.meta.url);
const names=['lib/credit-client-validation','lib/colombia-locations','lib/integraciones/movil-ai/holder-data-intake/service','lib/integraciones/movil-ai/holder-data-intake/record-review'];
const sha=value=>createHash('sha256').update(value).digest('hex');
const transpile=(source,name)=>{
  const result=ts.transpileModule(source,{fileName:name+'.ts',reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  if(result.diagnostics?.some(item=>item.category===ts.DiagnosticCategory.Error))throw Error('No se pudo compilar el comprobador protegido.');
  return result.outputText;
};
const modules=names.map(name=>{
  const source=readFileSync(resolve(root,name+'.ts'),'utf8').replace(/\r\n/g,'\n');
  return JSON.stringify(name)+':function(exports,require,module){\n'+transpile(source,name)+'\n}';
});
// Reuse exactly the official HMAC comparator declarations without loading
// Prisma, issuing a provider request, or including unrelated storage code.
const storage=readFileSync(resolve(root,'lib/datacredito/storage.ts'),'utf8').replace(/\r\n/g,'\n');
const ast=ts.createSourceFile('storage.ts',storage,ts.ScriptTarget.Latest,true);
const identityNames=['DataCreditoStorageConfigurationError','getAuditHmacSecret','normalizeDataCreditoDocument','normalizeDataCreditoSurname','hmacDataCreditoValue','buildDataCreditoIdentityHashes'];
const identitySource=identityNames.map(name=>{
  const item=ast.statements.find(node=>(ts.isFunctionDeclaration(node)||ts.isClassDeclaration(node))&&node.name?.text===name);
  if(!item)throw Error('Falta el comparador oficial.');
  return item.getText(ast);
}).join('\n');
modules.push('"official-identity":function(exports,require,module){\nconst {createHmac}=require("node:crypto");\n'+transpile(identitySource,'official-identity')+'\n}');
const bundle=Buffer.from(`"use strict";\nconst nativeRequire=require;const posix=nativeRequire('node:path').posix;\nconst modules={${modules.join(',\n')}};\nconst loaded=Object.create(null);\nfunction load(name){if(!Object.hasOwn(modules,name))throw Error('Importación no acreditada');if(loaded[name])return loaded[name].exports;const m={exports:{}};loaded[name]=m;const dependency=id=>id==='node:crypto'?nativeRequire(id):load(posix.normalize(posix.join(posix.dirname(name),id)));modules[name](m.exports,dependency,m);return m.exports;}\nmodule.exports={planHolderRecordReview:load('lib/integraciones/movil-ai/holder-data-intake/record-review').planHolderRecordReview,hashIdentity:load('official-identity').buildDataCreditoIdentityHashes};\n`,'utf8');
writeFileSync(target,bundle);console.log(JSON.stringify({artifact:'holder-record-review.cjs',sha256:sha(bundle),officialComparatorSha256:sha(identitySource)}));
