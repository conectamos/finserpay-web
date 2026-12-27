/** Lab projection of the public field contract of FINSER holder-data intake.
 * The source is the isolated FINSER candidate 1922cd4 (holder-data-intake/http.ts,
 * service.ts, credit-client-validation.ts and colombia-locations.ts). No
 * production service, database, session or credential is loaded here.
 */
export type LabFieldDescriptor = {
  name: string
  label: string
  type: 'text' | 'date' | 'tel' | 'email' | 'select'
  maxlength?: number
  pattern?: string
  options?: {value:string;label:string}[]
}

const field=(name:string,label:string,type:LabFieldDescriptor['type']='text',maxlength=180,pattern?:string):LabFieldDescriptor=>({name,label,type,maxlength,...(pattern?{pattern}:{})})
const choice=(name:string,label:string,options:LabFieldDescriptor['options'],maxlength=40):LabFieldDescriptor=>({name,label,type:'select',options,maxlength})
const simple=(...values:string[])=>values.map(value=>({value,label:value}))
const phone=(name:string,label:string)=>field(name,label,'tel',10,'[0-9]{10}')

const departments = [
  ['AMAZONAS','Amazonas'],['ANTIOQUIA','Antioquia'],['ARAUCA','Arauca'],['ATLANTICO','Atlántico'],
  ['BOGOTA_DC','Bogotá, D. C.'],['BOLIVAR','Bolívar'],['BOYACA','Boyacá'],['CALDAS','Caldas'],
  ['CAQUETA','Caquetá'],['CASANARE','Casanare'],['CAUCA','Cauca'],['CESAR','Cesar'],['CHOCO','Chocó'],
  ['CORDOBA','Córdoba'],['CUNDINAMARCA','Cundinamarca'],['GUAINIA','Guainía'],['GUAVIARE','Guaviare'],
  ['HUILA','Huila'],['LA_GUAJIRA','La Guajira'],['MAGDALENA','Magdalena'],['META','Meta'],['NARINO','Nariño'],
  ['NORTE_DE_SANTANDER','Norte de Santander'],['PUTUMAYO','Putumayo'],['QUINDIO','Quindío'],
  ['RISARALDA','Risaralda'],['SAN_ANDRES_PROVIDENCIA_Y_SANTA_CATALINA','San Andrés, Providencia y Santa Catalina'],
  ['SANTANDER','Santander'],['SUCRE','Sucre'],['TOLIMA','Tolima'],['VALLE_DEL_CAUCA','Valle del Cauca'],
  ['VAUPES','Vaupés'],['VICHADA','Vichada'],
].map(([value,label])=>({value,label}))

// City samples used by the authoritative FINSER location UI. A city outside
// this finite laboratory list is collected through the protected form.
const cities:Record<string,string[]>={
  AMAZONAS:['Leticia','Puerto Nariño'],ANTIOQUIA:['Medellín','Bello','Itagüí','Envigado','Rionegro'],
  ARAUCA:['Arauca','Arauquita','Saravena','Tame'],ATLANTICO:['Barranquilla','Soledad','Malambo','Puerto Colombia','Sabanalarga'],
  BOGOTA_DC:['Bogotá'],BOLIVAR:['Cartagena','Magangué','Turbaco','Arjona'],BOYACA:['Tunja','Duitama','Sogamoso','Chiquinquirá','Paipa'],
  CALDAS:['Manizales','Villamaría','Chinchiná','La Dorada'],CAQUETA:['Florencia','San Vicente del Caguán','Puerto Rico'],
  CASANARE:['Yopal','Aguazul','Villanueva','Paz de Ariporo'],CAUCA:['Popayán','Santander de Quilichao','Puerto Tejada','Patía'],
  CESAR:['Valledupar','Aguachica','Agustín Codazzi','Bosconia'],CHOCO:['Quibdó','Istmina','Condoto','Riosucio'],
  CORDOBA:['Montería','Cereté','Lorica','Sahagún','Montelíbano'],CUNDINAMARCA:['Soacha','Facatativá','Zipaquirá','Chía','Fusagasugá'],
  GUAINIA:['Inírida'],GUAVIARE:['San José del Guaviare','Calamar','El Retorno','Miraflores'],HUILA:['Neiva','Pitalito','Garzón','La Plata'],
  LA_GUAJIRA:['Riohacha','Maicao','Uribia','Manaure','San Juan del Cesar'],MAGDALENA:['Santa Marta','Ciénaga','Fundación','Plato','El Banco'],
  META:['Villavicencio','Granada','Acacías','Puerto López'],NARINO:['Pasto','Ipiales','Tumaco','Túquerres'],
  NORTE_DE_SANTANDER:['Cúcuta','Ocaña','Pamplona','Villa del Rosario','Los Patios'],PUTUMAYO:['Mocoa','Puerto Asís','Orito','Valle del Guamuez'],
  QUINDIO:['Armenia','Calarcá','Montenegro','Quimbaya'],RISARALDA:['Pereira','Dosquebradas','Santa Rosa de Cabal','La Virginia'],
  SAN_ANDRES_PROVIDENCIA_Y_SANTA_CATALINA:['San Andrés','Providencia'],SANTANDER:['Bucaramanga','Floridablanca','Girón','Piedecuesta','Barrancabermeja'],
  SUCRE:['Sincelejo','Corozal','Sampués','Tolú'],TOLIMA:['Ibagué','Espinal','Melgar','Honda','Lérida'],
  VALLE_DEL_CAUCA:['Cali','Palmira','Tuluá','Buenaventura','Buga'],VAUPES:['Mitú'],VICHADA:['Puerto Carreño','La Primavera','Santa Rosalía','Cumaribo'],
}

export const requiredHolderFields:LabFieldDescriptor[]=[
  field('clientePrimerNombre','Primer nombre','text',80),
  field('clientePrimerApellido','Primer apellido','text',80),
  choice('clienteTipoDocumento','Tipo de documento',[
    {value:'CEDULA_DE_CIUDADANIA',label:'Cédula de ciudadanía'},
    {value:'CEDULA_DE_EXTRANJERIA',label:'Cédula de extranjería'},
    {value:'PASAPORTE',label:'Pasaporte'},
    {value:'PPT',label:'Permiso por protección temporal'},
  ]),
  field('clienteDocumento','Número de documento','text',15,'[0-9]{5,15}'),
  field('clienteFechaExpedicion','Fecha de expedición','date',10),
  field('clienteFechaNacimiento','Fecha de nacimiento','date',10),
  phone('clienteTelefono','Celular con WhatsApp'),
  field('clienteCorreo','Correo electrónico','email',180),
  choice('clienteDepartamento','Departamento',departments,90),
  field('clienteCiudad','Ciudad o municipio','text',90),
  choice('clienteGenero','Género',[
    {value:'MASCULINO',label:'Masculino'},{value:'FEMENINO',label:'Femenino'},
    {value:'OTRO',label:'Otro'},{value:'PREFIERO_NO_DECIR',label:'Prefiero no decirlo'},
  ]),
  choice('clienteEstadoCivil','Estado civil',[
    {value:'SOLTERO',label:'Soltero(a)'},{value:'CASADO',label:'Casado(a)'},
    {value:'UNION_LIBRE',label:'Unión libre'},{value:'SEPARADO',label:'Separado(a)'},
    {value:'DIVORCIADO',label:'Divorciado(a)'},{value:'VIUDO',label:'Viudo(a)'},
  ]),
  choice('clienteEstrato','Estrato',simple('1','2','3','4','5','6'),20),
  field('clienteDireccion','Dirección completa','text',220),
]

export const optionalReferenceFields:LabFieldDescriptor[]=[
  field('referenciaFamiliar1Nombre','Nombre completo de la primera referencia'),
  field('referenciaFamiliar1Parentesco','Parentesco de la primera referencia','text',80),
  phone('referenciaFamiliar1Telefono','Celular de la primera referencia'),
  field('referenciaFamiliar2Nombre','Nombre completo de la segunda referencia'),
  field('referenciaFamiliar2Parentesco','Parentesco de la segunda referencia','text',80),
  phone('referenciaFamiliar2Telefono','Celular de la segunda referencia'),
]

export const basicFieldNames=['clienteDepartamento','clienteCiudad'] as const
export const allHolderFields=[...requiredHolderFields,...optionalReferenceFields]

function normalizedLocation(value:string){
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase()
}

export function validFlowResidence(department:unknown,city:unknown):boolean{
  if(typeof department!=='string'||typeof city!=='string'||!validFieldValue(requiredHolderFields[8],department)||!validFieldValue(requiredHolderFields[9],city))return false
  return (cities[department]??[]).some(value=>normalizedLocation(value)===normalizedLocation(city))
}

export function validFieldValue(descriptor:LabFieldDescriptor,value:unknown):value is string{
  if(typeof value!=='string'||!value||value!==value.trim()||value!==value.normalize('NFC')||value.length>(descriptor.maxlength??180)||/[\x00-\x1f\x7f]/.test(value))return false
  if(descriptor.options&&!descriptor.options.some(option=>option.value===value))return false
  if(descriptor.pattern&&!new RegExp(`^(?:${descriptor.pattern})$`).test(value))return false
  if(descriptor.type==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))return false
  if((descriptor.name==='clientePrimerNombre'||descriptor.name==='clientePrimerApellido')&&value.length<2)return false
  if(descriptor.name==='clienteDireccion'&&value.length<5)return false
  if(descriptor.type==='date'&&!isoDate(value))return false
  return true
}

function isoDate(value:string):Date|null{
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if(!match)return null
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3])
  const date=new Date(Date.UTC(year,month-1,day))
  return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day?date:null
}

/** Mirrors the protected intake's 14 mandatory or 20 consented field validation. */
export function validateCompleteHolderData(values:Record<string,string>,referencesAuthorized:boolean,now:Date):boolean{
  const descriptors=referencesAuthorized?allHolderFields:requiredHolderFields
  if(Object.keys(values).length!==descriptors.length||descriptors.some(descriptor=>!validFieldValue(descriptor,values[descriptor.name])))return false
  const birth=isoDate(values.clienteFechaNacimiento),issue=isoDate(values.clienteFechaExpedicion)
  const today=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()))
  if(!birth||!issue||birth>today||issue>today||issue<birth)return false
  if(referencesAuthorized){
    const phones=[values.clienteTelefono,values.referenciaFamiliar1Telefono,values.referenciaFamiliar2Telefono]
    if(new Set(phones).size!==phones.length)return false
  }
  return true
}
