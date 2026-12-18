import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const jiti = createJiti(import.meta.url);
const { validateCreditClientForm } = await jiti.import("../lib/credit-client-validation.ts");
const {
  COLOMBIA_DEPARTMENT_CITY_OPTIONS,
  COLOMBIA_DEPARTMENT_OPTIONS,
  getColombiaCityOptions,
  getColombiaDepartmentLabel,
} = await jiti.import("../lib/colombia-locations.ts");

const expectedDepartmentCodes = [
  "AMAZONAS",
  "ANTIOQUIA",
  "ARAUCA",
  "ATLANTICO",
  "BOGOTA_DC",
  "BOLIVAR",
  "BOYACA",
  "CALDAS",
  "CAQUETA",
  "CASANARE",
  "CAUCA",
  "CESAR",
  "CHOCO",
  "CORDOBA",
  "CUNDINAMARCA",
  "GUAINIA",
  "GUAVIARE",
  "HUILA",
  "LA_GUAJIRA",
  "MAGDALENA",
  "META",
  "NARINO",
  "NORTE_DE_SANTANDER",
  "PUTUMAYO",
  "QUINDIO",
  "RISARALDA",
  "SAN_ANDRES_PROVIDENCIA_Y_SANTA_CATALINA",
  "SANTANDER",
  "SUCRE",
  "TOLIMA",
  "VALLE_DEL_CAUCA",
  "VAUPES",
  "VICHADA",
];

const expectedDepartmentLabels = {
  AMAZONAS: "AMAZONAS",
  ANTIOQUIA: "ANTIOQUIA",
  ARAUCA: "ARAUCA",
  ATLANTICO: "ATLÁNTICO",
  BOGOTA_DC: "BOGOTÁ, D. C.",
  BOLIVAR: "BOLÍVAR",
  BOYACA: "BOYACÁ",
  CALDAS: "CALDAS",
  CAQUETA: "CAQUETÁ",
  CASANARE: "CASANARE",
  CAUCA: "CAUCA",
  CESAR: "CESAR",
  CHOCO: "CHOCÓ",
  CORDOBA: "CÓRDOBA",
  CUNDINAMARCA: "CUNDINAMARCA",
  GUAINIA: "GUAINÍA",
  GUAVIARE: "GUAVIARE",
  HUILA: "HUILA",
  LA_GUAJIRA: "LA GUAJIRA",
  MAGDALENA: "MAGDALENA",
  META: "META",
  NARINO: "NARIÑO",
  NORTE_DE_SANTANDER: "NORTE DE SANTANDER",
  PUTUMAYO: "PUTUMAYO",
  QUINDIO: "QUINDÍO",
  RISARALDA: "RISARALDA",
  SAN_ANDRES_PROVIDENCIA_Y_SANTA_CATALINA:
    "ARCHIPIÉLAGO DE SAN ANDRÉS, PROVIDENCIA Y SANTA CATALINA",
  SANTANDER: "SANTANDER",
  SUCRE: "SUCRE",
  TOLIMA: "TOLIMA",
  VALLE_DEL_CAUCA: "VALLE DEL CAUCA",
  VAUPES: "VAUPÉS",
  VICHADA: "VICHADA",
};

const normalize = (value) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();

test("el catalogo incluye los 32 departamentos y Bogota D. C.", () => {
  const optionCodes = COLOMBIA_DEPARTMENT_OPTIONS.map(({ value }) => value);
  const labels = COLOMBIA_DEPARTMENT_OPTIONS.map(({ label }) => normalize(label));

  assert.equal(optionCodes.length, 33);
  assert.deepEqual(optionCodes, expectedDepartmentCodes);
  assert.equal(new Set(optionCodes).size, 33);
  assert.equal(new Set(labels).size, 33);
  assert.ok(optionCodes.every((value) => /^[A-Z]+(?:_[A-Z]+)*$/.test(value)));
  assert.deepEqual(
    Object.fromEntries(
      COLOMBIA_DEPARTMENT_OPTIONS.map(({ value, label }) => [value, label])
    ),
    expectedDepartmentLabels
  );
});

test("cada departamento ofrece ciudades sin duplicados", () => {
  const mapCodes = Object.keys(COLOMBIA_DEPARTMENT_CITY_OPTIONS);

  assert.deepEqual(mapCodes, expectedDepartmentCodes);
  for (const [department, cities] of Object.entries(
    COLOMBIA_DEPARTMENT_CITY_OPTIONS
  )) {
    assert.ok(cities.length > 0, `${department} debe tener ciudades disponibles`);
    assert.ok(cities.every((city) => city === city.trim() && city.length > 0));
    assert.equal(
      new Set(cities.map(normalize)).size,
      cities.length,
      `${department} no debe repetir ciudades`
    );
  }
});

test("Bogota D. C. queda separada de Cundinamarca sin romper datos historicos", () => {
  assert.ok(
    COLOMBIA_DEPARTMENT_CITY_OPTIONS.BOGOTA_DC.some(
      (city) => normalize(city) === "BOGOTA"
    )
  );
  assert.ok(
    COLOMBIA_DEPARTMENT_CITY_OPTIONS.CUNDINAMARCA.every(
      (city) => normalize(city) !== "BOGOTA"
    )
  );
  assert.ok(getColombiaCityOptions("CUNDINAMARCA", "Bogota").includes("Bogota"));
  assert.equal(getColombiaDepartmentLabel("BOGOTA_DC"), "BOGOTÁ, D. C.");
  assert.equal(getColombiaDepartmentLabel("VALLE_DEL_CAUCA"), "VALLE DEL CAUCA");
});

function loadCustomerForm(controls) {
  const source = readFileSync(new URL("../app/dashboard/creditos/customer-details-form.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const control = tag => function Control(props) {
    controls[props.id] = props;
    return React.createElement(tag, props);
  };
  const dependencies = {
    react: React, "react/jsx-runtime": jsxRuntime,
    "next/image": { default: () => null },
    "lucide-react": new Proxy({}, { get: () => () => null }),
    "./customer-details-form.module.css": { default: {} },
    "@/app/_components/finser-ui": { Input: control("input"), Select: control("select"), Badge: "span", Button: "button" },
    "@/lib/credit-offer-financial-display": { getCreditOfferFinancialDisplay: () => null },
    "@/lib/credit-factory": {}, "@/lib/credit-contact-phones": {},
  };
  const exports = {};
  runInNewContext(code, { exports, require: name => dependencies[name] });
  return exports.default;
}

test("la fábrica conserva la ciudad histórica, la limpia al cambiar de departamento y admite municipios libres", () => {
  const consoleSource = readFileSync(
    new URL("../app/dashboard/creditos/credit-factory-console.tsx", import.meta.url),
    "utf8"
  );

  assert.match(consoleSource, /departmentOptions=\{COLOMBIA_DEPARTMENT_OPTIONS\}/);
  assert.match(consoleSource, /getColombiaCityOptions\(clienteDepartamento, clienteCiudad\)/);
  assert.match(consoleSource, /cities=\{cityOptions\}/);
  assert.doesNotMatch(consoleSource, /clienteCiudad && !cityOptions\.includes\(clienteCiudad\)/);

  // Exercise the actual callback from the parent with isolated React setters.
  const callback = consoleSource.match(/<CustomerDetailsForm\b[\s\S]*?onChange=\{(\(field, value\) => \{[\s\S]*?\n\s*\})\}/)?.[1];
  assert.ok(callback);
  const values = { clienteDocumento: "", clienteDepartamento: "CUNDINAMARCA", clienteCiudad: "Bogota" };
  const setters = Object.fromEntries(callback.match(/\bset[A-Z]\w+/g).map(key => [key, () => {}]));
  setters.setClienteDepartamento = value => { values.clienteDepartamento = value; };
  setters.setClienteCiudad = value => { values.clienteCiudad = value; };
  const controls = {};
  const Form = loadCustomerForm(controls);
  function render() {
    return renderToStaticMarkup(React.createElement(Form, {
      values, validation: { personalComplete: true, contactComplete: false, referencesComplete: false },
      approval: null, fieldProps: id => ({ id }), fieldError: () => "",
      documentOptions: [], departmentOptions: COLOMBIA_DEPARTMENT_OPTIONS, genderOptions: [], maritalOptions: [], strata: [],
      cities: getColombiaCityOptions(values.clienteDepartamento, values.clienteCiudad),
      onChange: runInNewContext(callback, { ...setters, clienteDepartamento: values.clienteDepartamento }),
    }));
  }
  const historic = render();
  assert.match(historic, /<option value="BOGOTA_DC">BOGOTÁ, D\. C\.<\/option>/);
  assert.match(historic, /<datalist id="cliente-ciudad-options">(?:<option[^>]*><\/option>)*<option value="Bogota"/);
  controls.clienteDepartamento.onChange({ target: { value: "CUNDINAMARCA" } });
  assert.equal(values.clienteCiudad, "Bogota");
  controls.clienteDepartamento.onChange({ target: { value: "VALLE_DEL_CAUCA" } });
  assert.equal(values.clienteDepartamento, "VALLE_DEL_CAUCA");
  assert.equal(values.clienteCiudad, "");
  assert.ok(validateCreditClientForm(values).errors.clienteCiudad);
  assert.match(render(), /<datalist id="cliente-ciudad-options">(?:<option[^>]*><\/option>)*<option value="Cali"/);
  assert.equal(controls.clienteCiudad.list, "cliente-ciudad-options");
  assert.equal(controls.clienteCiudad.disabled, false);
  const municipality = "Municipio de prueba";
  assert.ok(!getColombiaCityOptions(values.clienteDepartamento).includes(municipality));
  controls.clienteCiudad.onChange({ target: { value: municipality } });
  assert.equal(values.clienteCiudad, municipality);
  assert.equal(validateCreditClientForm(values).errors.clienteCiudad, undefined);
  assert.match(render(), /<input [^>]*id="clienteCiudad"[^>]*value="Municipio de prueba"/);
});

test("los documentos y resumenes convierten los codigos a nombres oficiales", () => {
  const creditRouteSource = readFileSync(
    new URL("../app/api/creditos/route.ts", import.meta.url),
    "utf8"
  );
  const documentsRouteSource = readFileSync(
    new URL("../app/api/creditos/[id]/documentos/route.ts", import.meta.url),
    "utf8"
  );
  const consoleSource = readFileSync(
    new URL("../app/dashboard/creditos/credit-factory-console.tsx", import.meta.url),
    "utf8"
  );

  assert.match(
    creditRouteSource,
    /const contratoSnapshot = \{[\s\S]*?\bcliente: \{[\s\S]*?departamento: getColombiaDepartmentLabel\(clienteDepartamento\)/
  );
  assert.match(creditRouteSource, /clienteDepartamento: clienteDepartamento \|\| null,\s*clienteCiudad: clienteCiudad \|\| null/);
  assert.match(
    documentsRouteSource,
    /getColombiaDepartmentLabel\(credito\.clienteDepartamento\)/
  );
  assert.ok(
    (
      consoleSource.match(
        /getColombiaDepartmentLabel\(\s*selectedCredit\.clienteDepartamento\s*\)/g
      ) || []
    ).length >= 3
  );
});
