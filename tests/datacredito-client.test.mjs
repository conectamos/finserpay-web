import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  createDataCreditoClient,
  DataCreditoError,
} = await jiti.import("../lib/datacredito/client.ts");
const {
  allowsDataCreditoNonProductionProvider,
  getDataCreditoPublicConfig,
  resolveDataCreditoConfig,
} = await jiti.import("../lib/datacredito/config.ts");
const { parseDataCreditoQueryResponse } = await jiti.import(
  "../lib/datacredito/response.ts"
);
const { DATACREDITO_NO_INFORMATION_SCORE } = await jiti.import(
  "../lib/datacredito/policy.ts"
);

const baseEnv = Object.freeze({
  DATACREDITO_API_BASE_URL: "https://service-fixture.datacredito.com.co",
  DATACREDITO_AUTH_BASE_URL: "https://auth-fixture.datacredito.com.co",
  DATACREDITO_CLIENT_ID: "fixture-client",
  DATACREDITO_CLIENT_SECRET: "fixture-client-secret",
  DATACREDITO_ENVIRONMENT: "uat",
  DATACREDITO_PASSWORD: "fixture-password",
  DATACREDITO_QUERY_ENABLED: "true",
  DATACREDITO_RESPONSE_MAX_BYTES: "16384",
  DATACREDITO_TIMEOUT_MS: "3000",
  DATACREDITO_USERNAME: "fixture-user",
});

const testSignal = () => new AbortController().signal;

function providerPayload({
  hasInformation = true,
  rootStatus = "ACCEPTED",
  score = "731",
  transactionCode = "03",
} = {}) {
  return {
    status: rootStatus,
    content: {
      infoTransaccion: {
        codigosRespuesta: [
          { clave: "HC", valor: "11" },
          { clave: "TX", valor: transactionCode },
        ],
      },
      respuesta: {
        informacionRiesgo: {
          conInformacion: hasInformation,
          score,
        },
      },
    },
  };
}

function jsonResponse(payload, init = {}) {
  return new Response(JSON.stringify(payload), {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
}

test("autentica con headers privados y envia solo los tres datos requeridos", async () => {
  const calls = [];
  let clock = 10_000;
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async (url, init) => {
      calls.push({ init, url: String(url) });

      if (calls.length === 1) {
        return jsonResponse({
          access_token: "fixture-access-token",
          expires_in: "1800",
        });
      }

      return jsonResponse(providerPayload());
    },
    now: () => {
      clock += 11;
      return clock;
    },
    timeoutSignal: testSignal,
  });

  const result = await client.queryDataCreditoNaturalPerson({
    correlationId: "dc-test-0001",
    documentNumber: "9001234",
    firstSurname: "Apellido",
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[1].init.redirect, "error");
  assert.equal(
    calls[0].url,
    "https://auth-fixture.datacredito.com.co/spla/oauth2/v1/token"
  );
  const tokenHeaders = new Headers(calls[0].init.headers);
  assert.equal(tokenHeaders.get("client_id"), "fixture-client");
  assert.equal(tokenHeaders.get("client_secret"), "fixture-client-secret");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    password: "fixture-password",
    username: "fixture-user",
  });
  assert.equal(
    calls[1].url,
    "https://service-fixture.datacredito.com.co/co/cs/midecisor/v1/client"
  );
  const queryHeaders = new Headers(calls[1].init.headers);
  assert.equal(
    queryHeaders.get("authorization"),
    "Bearer fixture-access-token"
  );
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    apellidoRazonSocial: "Apellido",
    numeroIdentificacion: "9001234",
    tipoIdentificacion: "1",
  });
  assert.deepEqual(result, {
    durationMs: 11,
    hasInformation: true,
    outcome: "SCORE",
    providerPayload: providerPayload(),
    providerStatus: "ACCEPTED",
    score: 731,
    transactionCode: "03",
  });
});

test("comparte una sola solicitud de token entre consultas concurrentes", async () => {
  let releaseToken;
  const tokenGate = new Promise((resolve) => {
    releaseToken = resolve;
  });
  let tokenRequests = 0;
  let queryRequests = 0;
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async (url) => {
      if (String(url).includes("/token")) {
        tokenRequests += 1;
        await tokenGate;
        return jsonResponse({
          access_token: "fixture-shared-token",
          expires_in: "1800",
        });
      }

      queryRequests += 1;
      return jsonResponse(providerPayload({ score: "612" }));
    },
    timeoutSignal: testSignal,
  });

  const first = client.queryDataCreditoNaturalPerson({
    correlationId: "dc-concurrent-01",
    documentNumber: "8001111",
    firstSurname: "Primero",
  });
  const second = client.queryDataCreditoNaturalPerson({
    correlationId: "dc-concurrent-02",
    documentNumber: "8002222",
    firstSurname: "Segundo",
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tokenRequests, 1);
  releaseToken();
  await Promise.all([first, second]);
  assert.equal(tokenRequests, 1);
  assert.equal(queryRequests, 2);
});

test("invalida el token y reintenta exactamente una vez despues de un 401", async () => {
  let tokenRequests = 0;
  let queryRequests = 0;
  let dispatches = 0;
  const seenAuthorization = [];
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async (url, init) => {
      if (String(url).includes("/token")) {
        tokenRequests += 1;
        return jsonResponse({
          access_token: `fixture-token-${tokenRequests}`,
          expires_in: "1800",
        });
      }

      queryRequests += 1;
      seenAuthorization.push(new Headers(init.headers).get("authorization"));
      return queryRequests === 1
        ? new Response(null, { status: 401 })
        : jsonResponse(providerPayload({ score: "688" }));
    },
    timeoutSignal: testSignal,
  });

  const result = await client.queryDataCreditoNaturalPerson({
    correlationId: "dc-retry-0001",
    documentNumber: "7001234",
    firstSurname: "Prueba",
    onProviderDispatch: () => { dispatches += 1; },
  });

  assert.equal(result.score, 688);
  assert.equal(tokenRequests, 2);
  assert.equal(queryRequests, 2);
  assert.equal(dispatches, 2);
  assert.deepEqual(seenAuthorization, [
    "Bearer fixture-token-1",
    "Bearer fixture-token-2",
  ]);
});

test("no reintenta errores distintos de 401", async () => {
  let queryRequests = 0;
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async (url) => {
      if (String(url).includes("/token")) {
        return jsonResponse({
          access_token: "fixture-access-token",
          expires_in: "1800",
        });
      }

      queryRequests += 1;
      return new Response(null, { status: 503 });
    },
    timeoutSignal: testSignal,
  });

  await assert.rejects(
    client.queryDataCreditoNaturalPerson({
      correlationId: "dc-no-retry-01",
      documentNumber: "6001234",
      firstSurname: "Control",
    }),
    (error) => {
      assert.ok(error instanceof DataCreditoError);
      assert.equal(error.code, "PROVIDER_UNAVAILABLE");
      assert.equal(error.providerHttpStatus, 503);
      assert.equal(error.retryable, true);
      return true;
    }
  );
  assert.equal(queryRequests, 1);
});

test("detiene la consulta despues del segundo 401", async () => {
  let tokenRequests = 0;
  let queryRequests = 0;
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async (url) => {
      if (String(url).includes("/token")) {
        tokenRequests += 1;
        return jsonResponse({
          access_token: `fixture-denied-token-${tokenRequests}`,
          expires_in: "1800",
        });
      }

      queryRequests += 1;
      return new Response(null, { status: 401 });
    },
    timeoutSignal: testSignal,
  });

  await assert.rejects(
    client.queryDataCreditoNaturalPerson({
      correlationId: "dc-two-401-01",
      documentNumber: "6501234",
      firstSurname: "Control",
    }),
    (error) =>
      error instanceof DataCreditoError &&
      error.code === "AUTHENTICATION_FAILED" &&
      error.providerHttpStatus === 401
  );
  assert.equal(tokenRequests, 2);
  assert.equal(queryRequests, 2);
});

test("distingue la respuesta explicita sin informacion del puntaje valido", () => {
  const noInformationCases = [
    providerPayload({ transactionCode: "17" }),
    providerPayload({ hasInformation: false }),
    providerPayload({ hasInformation: "no" }),
  ];

  for (const payload of noInformationCases) {
    const result = parseDataCreditoQueryResponse(payload, 14.6);
    assert.equal(result.outcome, "SIN_INFORMACION");
    assert.equal(result.score, DATACREDITO_NO_INFORMATION_SCORE);
    assert.equal(result.durationMs, 15);
  }

  const zeroScore = parseDataCreditoQueryResponse(
    providerPayload({ score: "0" }),
    3
  );
  assert.equal(zeroScore.outcome, "SCORE");
  assert.equal(zeroScore.score, 0);

  for (const score of ["950", "951", "1000", 951, 1000]) {
    const result = parseDataCreditoQueryResponse(providerPayload({ score, transactionCode: "01" }), 3);
    assert.equal(result.outcome, "SCORE");
    assert.equal(result.score, Number(score));
  }
});

test("mantiene cerrados los estados tecnicos o inconsistentes", () => {
  const missingInformationFlag = providerPayload();
  delete missingInformationFlag.content.respuesta.informacionRiesgo.conInformacion;

  const cases = [
    providerPayload({
      rootStatus: "PRECONDITION_FAILED",
      transactionCode: "17",
    }),
    providerPayload({ transactionCode: "09" }),
    providerPayload({ hasInformation: false, transactionCode: "09" }),
    missingInformationFlag,
    providerPayload({ hasInformation: "desconocido" }),
    providerPayload({ score: "731.5" }),
    providerPayload({ score: "1001" }),
    providerPayload({ score: 1001 }),
    providerPayload({ score: null }),
    providerPayload({ score: "sin-puntaje" }),
    providerPayload({ score: "-1" }),
  ];

  for (const payload of cases) {
    const result = parseDataCreditoQueryResponse(payload, 14.6);
    assert.equal(result.outcome, "INVALID");
    assert.equal(result.score, null);
    assert.equal(result.durationMs, 15);
  }

  const invalidScoreWithInformation = parseDataCreditoQueryResponse(
    providerPayload({ score: "sin-puntaje" }),
    9
  );
  assert.equal(invalidScoreWithInformation.hasInformation, true);
  assert.equal(invalidScoreWithInformation.score, null);
});

test("rechaza hosts ajenos, HTTP y rutas que puedan cambiar el destino", () => {
  assert.throws(
    () =>
      resolveDataCreditoConfig({
        ...baseEnv,
        DATACREDITO_API_BASE_URL: "https://api.invalid.example",
      }),
    (error) => error instanceof DataCreditoError && error.code === "CONFIGURATION_ERROR"
  );
  assert.throws(
    () =>
      resolveDataCreditoConfig({
        ...baseEnv,
        DATACREDITO_AUTH_BASE_URL: "http://auth-fixture.datacredito.com.co",
      }),
    (error) => error instanceof DataCreditoError && error.code === "CONFIGURATION_ERROR"
  );
  assert.throws(
    () =>
      resolveDataCreditoConfig({
        ...baseEnv,
        DATACREDITO_QUERY_PATH: "//api.invalid.example/query",
      }),
    (error) => error instanceof DataCreditoError && error.code === "CONFIGURATION_ERROR"
  );
  assert.throws(
    () =>
      resolveDataCreditoConfig({
        ...baseEnv,
        DATACREDITO_QUERY_PATH: "/co/%2e%2e/otra-ruta",
      }),
    (error) => error instanceof DataCreditoError && error.code === "CONFIGURATION_ERROR"
  );
});

test("productionReady exige ambiente y ambos hosts productivos exactos", () => {
  const productionEnv = {
    ...baseEnv,
    DATACREDITO_API_BASE_URL: "https://api.datacredito.com.co",
    DATACREDITO_AUTH_BASE_URL: "https://api.datacredito.com.co",
    DATACREDITO_ENVIRONMENT: "production",
  };

  assert.equal(getDataCreditoPublicConfig(productionEnv).productionReady, true);
  assert.equal(
    getDataCreditoPublicConfig({ ...productionEnv, DATACREDITO_ENVIRONMENT: "uat" })
      .productionReady,
    false
  );
  assert.equal(
    getDataCreditoPublicConfig({
      ...productionEnv,
      DATACREDITO_AUTH_BASE_URL: "https://uat-api.datacredito.com.co",
    }).productionReady,
    false
  );
  assert.equal(
    getDataCreditoPublicConfig({
      ...productionEnv,
      DATACREDITO_API_BASE_URL: "https://proxy.api.datacredito.com.co",
    }).productionReady,
    false
  );
  assert.equal(
    allowsDataCreditoNonProductionProvider({
      DATACREDITO_ALLOW_NON_PRODUCTION_PROVIDER: "true",
    }),
    true
  );
  assert.equal(allowsDataCreditoNonProductionProvider({}), false);
});

test("rechaza redirects sin reenviar credenciales ni datos personales", async () => {
  const calls = [];
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async (url, init) => {
      calls.push({ init, url: String(url) });
      assert.equal(init.redirect, "error");
      throw new TypeError("fixture redirect target with private values");
    },
    timeoutSignal: testSignal,
  });

  await assert.rejects(
    client.queryDataCreditoNaturalPerson({
      correlationId: "dc-redirect-01",
      documentNumber: "5101234",
      firstSurname: "Seguro",
    }),
    (error) => {
      assert.ok(error instanceof DataCreditoError);
      assert.equal(error.code, "NETWORK_ERROR");
      assert.doesNotMatch(
        error.message,
        /fixture redirect target|fixture-password|fixture-client-secret|5101234/
      );
      return true;
    }
  );

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://auth-fixture.datacredito.com.co/spla/oauth2/v1/token"
  );
});

test("aplica el maximo de respuesta antes de cargar el contenido", async () => {
  let calls = 0;
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({
          access_token: "fixture-access-token",
          expires_in: "1800",
        });
      }

      return new Response("{}", {
        headers: { "Content-Length": "16385" },
      });
    },
    timeoutSignal: testSignal,
  });

  await assert.rejects(
    client.queryDataCreditoNaturalPerson({
      correlationId: "dc-size-0001",
      documentNumber: "5001234",
      firstSurname: "Limite",
    }),
    (error) =>
      error instanceof DataCreditoError && error.code === "RESPONSE_TOO_LARGE"
  );
});

test("normaliza timeouts sin incluir detalles de red o credenciales", async () => {
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async () => {
      throw new DOMException("fixture internal detail", "TimeoutError");
    },
    timeoutSignal: testSignal,
  });

  await assert.rejects(
    client.queryDataCreditoNaturalPerson({
      correlationId: "dc-timeout-01",
      documentNumber: "4001234",
      firstSurname: "Tiempo",
    }),
    (error) => {
      assert.ok(error instanceof DataCreditoError);
      assert.equal(error.code, "TIMEOUT");
      assert.doesNotMatch(error.message, /fixture internal detail|fixture-password/);
      return true;
    }
  );
});

test("normaliza una respuesta interrumpida como error tipado", async () => {
  let calls = 0;
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({
          access_token: "fixture-access-token",
          expires_in: "1800",
        });
      }

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("fixture stream detail"));
          },
        })
      );
    },
    timeoutSignal: testSignal,
  });

  await assert.rejects(
    client.queryDataCreditoNaturalPerson({
      correlationId: "dc-stream-0001",
      documentNumber: "4501234",
      firstSurname: "Flujo",
    }),
    (error) => {
      assert.ok(error instanceof DataCreditoError);
      assert.equal(error.code, "NETWORK_ERROR");
      assert.doesNotMatch(error.message, /fixture stream detail/);
      return true;
    }
  );
});

test("valida cedula, apellido y correlacion antes de llamar al proveedor", async () => {
  let calls = 0;
  const client = createDataCreditoClient({
    env: baseEnv,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({});
    },
    timeoutSignal: testSignal,
  });

  for (const input of [
    {
      correlationId: "dc-invalid-01",
      documentNumber: "12.34",
      firstSurname: "Apellido",
    },
    {
      correlationId: "dc-invalid-02",
      documentNumber: "3001234",
      firstSurname: "Apellido7",
    },
    {
      correlationId: "bad",
      documentNumber: "3001234",
      firstSurname: "Apellido",
    },
  ]) {
    await assert.rejects(
      client.queryDataCreditoNaturalPerson(input),
      (error) => error instanceof DataCreditoError && error.code === "VALIDATION_ERROR"
    );
  }

  assert.equal(calls, 0);
});


test("OAuth fallido nunca marca despacho ni envía consulta y mantiene los códigos públicos", async () => {
  for (const [failure, code] of [["TIMEOUT", "TIMEOUT"], [401, "AUTHENTICATION_FAILED"], [500, "PROVIDER_UNAVAILABLE"], ["JSON", "INVALID_RESPONSE"]]) {
    let requests = 0; let dispatches = 0;
    const client = createDataCreditoClient({ env: baseEnv, timeoutSignal: testSignal,
      fetchImpl: async url => {
        requests += 1; assert.ok(String(url).endsWith("/token"));
        if (failure === "TIMEOUT") throw new DOMException("fixture-password private detail", "TimeoutError");
        return failure === "JSON" ? new Response("not-json") : new Response(null, { status: failure });
      },
    });
    await assert.rejects(client.queryDataCreditoNaturalPerson({ correlationId: "dc-auth-stage-01", documentNumber: "4001234", firstSurname: "Tiempo",
      onProviderDispatch: () => { dispatches += 1; } }), error => {
      assert.ok(error instanceof DataCreditoError); assert.equal(error.code, code); assert.equal(error.phase, "AUTH_TOKEN");
      assert.equal(error.correlationId, "dc-auth-stage-01"); assert.doesNotMatch(error.message, /fixture-password|private detail|4001234/); return true;
    });
    assert.equal(requests, 1); assert.equal(dispatches, 0);
  }
});

test("timeout de consulta marca un único despacho justo antes del POST sin serializar el callback", async () => {
  const events = []; let queries = 0;
  const client = createDataCreditoClient({ env: baseEnv, timeoutSignal: testSignal,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith("/token")) { events.push("oauth"); return jsonResponse({ access_token: "fixture-token", expires_in: "1800" }); }
      queries += 1; events.push("query"); assert.deepEqual(events, ["oauth", "dispatch", "query"]);
      assert.deepEqual(JSON.parse(init.body), { apellidoRazonSocial: "Tiempo", numeroIdentificacion: "4001234", tipoIdentificacion: "1" });
      assert.doesNotMatch(init.body, /onProviderDispatch|callback/);
      throw new DOMException("fixture-client-secret private detail", "TimeoutError");
    },
  });
  await assert.rejects(client.queryDataCreditoNaturalPerson({ correlationId: "dc-query-stage-01", documentNumber: "4001234", firstSurname: "Tiempo",
    onProviderDispatch: () => { events.push("dispatch"); } }), error => {
    assert.equal(error.code, "TIMEOUT"); assert.equal(error.phase, "QUERY_REQUEST"); assert.equal(error.httpStatus, 504);
    assert.doesNotMatch(error.message, /fixture-client-secret|private detail|4001234/); return true;
  });
  assert.equal(queries, 1);
});

test("un 401 de consulta seguido de OAuth fallido conserva el despacho previo sin repetir el POST", async () => {
  let auth = 0; let queries = 0; let dispatches = 0;
  const client = createDataCreditoClient({ env: baseEnv, timeoutSignal: testSignal,
    fetchImpl: async url => {
      if (String(url).endsWith("/token")) {
        auth += 1; if (auth === 2) throw new DOMException("private token failure", "TimeoutError");
        return jsonResponse({ access_token: "fixture-token", expires_in: "1800" });
      }
      queries += 1; return new Response(null, { status: 401 });
    },
  });
  await assert.rejects(client.queryDataCreditoNaturalPerson({ correlationId: "dc-refresh-stage-01", documentNumber: "4001234", firstSurname: "Tiempo",
    onProviderDispatch: () => { dispatches += 1; } }), error => error.code === "TIMEOUT" && error.phase === "AUTH_TOKEN");
  assert.equal(auth, 2); assert.equal(queries, 1); assert.equal(dispatches, 1);
});

test("si falla el control previo al despacho, incluso asincrónicamente, no se envía la consulta", async () => {
  for (const asynchronous of [false, true]) {
    let auth = 0; let queries = 0; let dispatches = 0;
    const client = createDataCreditoClient({ env: baseEnv, timeoutSignal: testSignal,
      fetchImpl: async url => {
        if (String(url).endsWith("/token")) { auth += 1; return jsonResponse({ access_token: "fixture-token", expires_in: "1800" }); }
        queries += 1; return jsonResponse(providerPayload());
      },
    });
    const reject = () => { dispatches += 1; throw new Error("private callback detail 4001234"); };
    await assert.rejects(client.queryDataCreditoNaturalPerson({ correlationId: "dc-guard-stage-01", documentNumber: "4001234", firstSurname: "Tiempo",
      onProviderDispatch: asynchronous ? async () => reject() : reject }), error => {
      assert.equal(error.phase, "QUERY_REQUEST"); assert.equal(error.code, "NETWORK_ERROR"); assert.doesNotMatch(error.message, /private callback|4001234/); return true;
    });
    assert.equal(auth, 1); assert.equal(queries, 0); assert.equal(dispatches, 1);
  }
});

test("abort al leer un body asíncrono conserva TIMEOUT y distingue OAuth de la respuesta de consulta", async () => {
  for (const phase of ["AUTH_TOKEN", "QUERY_RESPONSE"]) {
    for (const abortName of ["AbortError", "TimeoutError"]) {
      let queries = 0; let dispatches = 0;
      const client = createDataCreditoClient({ env: baseEnv, timeoutSignal: testSignal,
        fetchImpl: async url => {
          const token = String(url).endsWith("/token");
          if (token && phase !== "AUTH_TOKEN") return jsonResponse({ access_token: "fixture-token", expires_in: "1800" });
          if (!token) queries += 1;
          return new Response(new ReadableStream({ start(controller) {
            controller.enqueue(new TextEncoder().encode('{"partial":'));
            setImmediate(() => controller.error(new DOMException("private stream detail", abortName)));
          } }));
        },
      });
      await assert.rejects(client.queryDataCreditoNaturalPerson({ correlationId: "dc-body-stage-01", documentNumber: "4001234", firstSurname: "Tiempo",
        onProviderDispatch: () => { dispatches += 1; } }), error => {
        assert.equal(error.code, "TIMEOUT"); assert.equal(error.phase, phase); assert.equal(error.httpStatus, 504);
        assert.equal(error.providerHttpStatus, 200); assert.doesNotMatch(error.message, /private stream detail|4001234/); return true;
      });
      assert.equal(queries, phase === "AUTH_TOKEN" ? 0 : 1); assert.equal(dispatches, queries);
    }
  }
});

test("fallo de token compartido mantiene la fase y correlación de cada solicitante sin mutar el error compartido", async () => {
  let rejectToken; let requests = 0; let dispatches = 0;
  const pendingToken = new Promise((_resolve, reject) => { rejectToken = reject; });
  const client = createDataCreditoClient({ env: baseEnv, timeoutSignal: testSignal,
    fetchImpl: async url => { requests += 1; assert.ok(String(url).endsWith("/token")); return pendingToken; },
  });
  const results = Promise.allSettled(["dc-token-caller-01", "dc-token-caller-02"].map(correlationId => client.queryDataCreditoNaturalPerson({
    correlationId, documentNumber: "4001234", firstSurname: "Tiempo", onProviderDispatch: () => { dispatches += 1; },
  })));
  rejectToken(new DOMException("fixture-password private token detail", "TimeoutError"));
  const failures = (await results).map(result => { assert.equal(result.status, "rejected"); return result.reason; });
  assert.notEqual(failures[0], failures[1]);
  for (const [index, failure] of failures.entries()) {
    assert.equal(failure.correlationId, `dc-token-caller-0${index + 1}`); assert.equal(failure.phase, "AUTH_TOKEN"); assert.equal(failure.code, "TIMEOUT");
    assert.doesNotMatch(failure.message, /fixture-password|private token detail|4001234/);
  }
  assert.equal(requests, 1); assert.equal(dispatches, 0);
});
