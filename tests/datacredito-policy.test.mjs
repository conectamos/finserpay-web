import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
});
const {
  DATACREDITO_DEFAULT_ANDROID_INSTALLMENT_COUNT,
  DATACREDITO_DEFAULT_IPHONE_INSTALLMENT_COUNT,
  DATACREDITO_DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT,
  DATACREDITO_LEGACY_MAX_SCORE,
  DATACREDITO_MAX_SCORE,
  DATACREDITO_NO_INFORMATION_SCORE,
  DATACREDITO_RISK_METRIC_VERSION,
  DataCreditoPolicyValidationError,
  isDataCreditoNoInformationScore,
  normalizeDataCreditoPlatform,
  parseDataCreditoPolicyBands,
  parseDataCreditoPolicyPriorityRules,
  resolveDataCreditoDecision,
  resolveDataCreditoOfferFinancingTerms,
} = await jiti.import("../lib/datacredito/policy.ts");

function completeBands() {
  return [
    {
      id: "android-bajo",
      platform: "ANDROID",
      scoreMin: 0,
      scoreMax: 499,
      decision: "RECHAZADO",
      initialPaymentPercentage: 40,
      suretyPercentage: 20,
      maxFinancedAmount: 600_000,
    },
    {
      id: "android-alto",
      platform: "ANDROID",
      scoreMin: 500,
      scoreMax: 950,
      decision: "APROBADO",
      initialPaymentPercentage: 15.5,
      suretyPercentage: 7.25,
      maxFinancedAmount: 1_800_000,
    },
    {
      id: "iphone-bajo",
      platform: "IPHONE",
      scoreMin: 0,
      scoreMax: 699,
      decision: "RECHAZADO",
      initialPaymentPercentage: 50,
      suretyPercentage: 25,
      maxFinancedAmount: 850_000,
    },
    {
      id: "iphone-alto",
      platform: "IPHONE",
      scoreMin: 700,
      scoreMax: 950,
      decision: "APROBADO",
      initialPaymentPercentage: 30,
      suretyPercentage: 12,
      maxFinancedAmount: 2_500_000,
    },
    {
      id: "android-sin-informacion",
      platform: "ANDROID",
      scoreMin: DATACREDITO_NO_INFORMATION_SCORE,
      scoreMax: DATACREDITO_NO_INFORMATION_SCORE,
      decision: "APROBADO",
      initialPaymentPercentage: 40,
      suretyPercentage: 85,
      maxFinancedAmount: 600_000,
    },
    {
      id: "iphone-sin-informacion",
      platform: "IPHONE",
      scoreMin: DATACREDITO_NO_INFORMATION_SCORE,
      scoreMax: DATACREDITO_NO_INFORMATION_SCORE,
      decision: "RECHAZADO",
      initialPaymentPercentage: 45,
      suretyPercentage: 90,
      maxFinancedAmount: 600_000,
    },
    {
      id: "android-951-1000",
      platform: "ANDROID",
      scoreMin: 951,
      scoreMax: 1000,
      decision: "APROBADO",
      initialPaymentPercentage: 0,
      suretyPercentage: 75,
      maxFinancedAmount: 2_500_000,
      installmentCount: 16,
      maxInstallmentAmount: null,
    },
    {
      id: "iphone-951-1000",
      platform: "IPHONE",
      scoreMin: 951,
      scoreMax: 1000,
      decision: "APROBADO",
      initialPaymentPercentage: 20,
      suretyPercentage: 75,
      maxFinancedAmount: 4_000_000,
      installmentCount: 48,
      maxInstallmentAmount: 160_000,
    },
  ];
}

function finserCommercialBands() {
  const rules = [
    [-1, -1, 40, 85, 600_000],
    [0, 200, 30, 80, 850_000],
    [201, 400, 20, 75, 1_000_000],
    [401, 500, 15, 70, 1_200_000],
    [501, 700, 10, 60, 1_800_000],
    [701, 800, 5, 40, 2_200_000],
    [801, 950, 0, 25, 2_500_000],
    [951, 1000, 7, 30, 2_800_000],
  ];

  return ["ANDROID", "IPHONE"].flatMap((platform) =>
    rules.map(
      ([scoreMin, scoreMax, initialPaymentPercentage, suretyPercentage, maxFinancedAmount]) => ({
        id: platform.toLowerCase() + "-" + scoreMin + "-" + scoreMax,
        platform,
        scoreMin,
        scoreMax,
        decision: "APROBADO",
        initialPaymentPercentage,
        suretyPercentage,
        maxFinancedAmount,
      })
    )
  );
}

function strictFinancingBands() {
  return completeBands().map((band) => ({
    ...band,
    installmentCount: band.installmentCount ?? (
      band.platform === "IPHONE"
        ? DATACREDITO_DEFAULT_IPHONE_INSTALLMENT_COUNT
        : DATACREDITO_DEFAULT_ANDROID_INSTALLMENT_COUNT),
    maxInstallmentAmount: band.maxInstallmentAmount ?? (
      band.platform === "IPHONE"
        ? DATACREDITO_DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT
        : null),
  }));
}

test("normaliza unicamente las plataformas soportadas", () => {
  assert.equal(normalizeDataCreditoPlatform(" android "), "ANDROID");
  assert.equal(normalizeDataCreditoPlatform("iPhone"), "IPHONE");
  assert.equal(normalizeDataCreditoPlatform("WEB"), null);
});

test("resuelve terminos historicos solo cuando los campos no existen", () => {
  assert.deepEqual(resolveDataCreditoOfferFinancingTerms("ANDROID", {}), {
    installmentCount: DATACREDITO_DEFAULT_ANDROID_INSTALLMENT_COUNT,
    maxInstallmentAmount: null,
    usedLegacyFallback: true,
  });
  assert.deepEqual(resolveDataCreditoOfferFinancingTerms("IPHONE", {}), {
    installmentCount: DATACREDITO_DEFAULT_IPHONE_INSTALLMENT_COUNT,
    maxInstallmentAmount: DATACREDITO_DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT,
    usedLegacyFallback: true,
  });
  assert.deepEqual(
    resolveDataCreditoOfferFinancingTerms("IPHONE", {
      installmentCount: 36,
      maxInstallmentAmount: 175_000,
    }),
    {
      installmentCount: 36,
      maxInstallmentAmount: 175_000,
      usedLegacyFallback: false,
    }
  );

  assert.equal(
    resolveDataCreditoOfferFinancingTerms("ANDROID", {
      installmentCount: null,
    }),
    null
  );
  assert.equal(
    resolveDataCreditoOfferFinancingTerms("IPHONE", {
      installmentCount: 24,
      maxInstallmentAmount: null,
    }),
    null
  );
  assert.equal(
    resolveDataCreditoOfferFinancingTerms("ANDROID", {
      installmentCount: 16,
      maxInstallmentAmount: 160_000,
    }),
    null
  );
});

test("exige terminos financieros explicitos al publicar una politica", () => {
  assert.throws(
    () =>
      parseDataCreditoPolicyBands(completeBands(), {
        requireFinancingTerms: true,
      }),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some((issue) => issue.includes("plazo")) &&
      error.issues.some((issue) => issue.includes("tope de cuota"))
  );

  const strict = parseDataCreditoPolicyBands(strictFinancingBands(), {
    requireFinancingTerms: true,
  });
  assert.equal(
    strict.find((band) => band.platform === "ANDROID").installmentCount,
    16
  );
  assert.equal(
    strict.find((band) => band.platform === "ANDROID").maxInstallmentAmount,
    null
  );
  assert.equal(
    strict.find((band) => band.platform === "IPHONE").installmentCount,
    24
  );
  assert.equal(
    strict.find((band) => band.platform === "IPHONE").maxInstallmentAmount,
    160_000
  );

  for (const replacement of [
    { id: "android-bajo", installmentCount: 61 },
    { id: "android-bajo", maxInstallmentAmount: 160_000 },
    { id: "iphone-bajo", maxInstallmentAmount: null },
    { id: "iphone-bajo", maxInstallmentAmount: 100_000_001 },
  ]) {
    const bands = strictFinancingBands();
    const index = bands.findIndex((band) => band.id === replacement.id);
    bands[index] = { ...bands[index], ...replacement };
    assert.throws(
      () =>
        parseDataCreditoPolicyBands(bands, {
          requireFinancingTerms: true,
        }),
      DataCreditoPolicyValidationError
    );
  }
});

test("acepta una regla sin informacion y cobertura completa por plataforma", () => {
  const parsed = parseDataCreditoPolicyBands(completeBands());
  assert.equal(parsed.length, 8);
  assert.deepEqual(
    parsed.map((band) => `${band.platform}:${band.scoreMin}-${band.scoreMax}`),
    [
      "ANDROID:-1--1",
      "ANDROID:0-499",
      "ANDROID:500-950",
      "ANDROID:951-1000",
      "IPHONE:-1--1",
      "IPHONE:0-699",
      "IPHONE:700-950",
      "IPHONE:951-1000",
    ]
  );
  assert.equal(isDataCreditoNoInformationScore(-1), true);
  assert.equal(isDataCreditoNoInformationScore("-1"), true);
  assert.equal(isDataCreditoNoInformationScore(-2), false);
});

test("exige exactamente una regla sin informacion por plataforma", () => {
  const missing = completeBands().filter(
    (band) => band.id !== "android-sin-informacion"
  );
  assert.throws(
    () => parseDataCreditoPolicyBands(missing),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.includes(
        "Debe existir exactamente una regla sin informacion para ANDROID"
      )
  );

  const bands = completeBands();
  const duplicate = {
    ...bands.find((band) => band.id === "iphone-sin-informacion"),
    id: "iphone-sin-informacion-2",
  };
  assert.throws(
    () => parseDataCreditoPolicyBands([...bands, duplicate]),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.includes(
        "Debe existir exactamente una regla sin informacion para IPHONE"
      )
  );
});

test("rechaza negativos del proveedor y rangos mixtos como reglas", () => {
  for (const replacement of [
    { scoreMin: -2, scoreMax: -2 },
    { scoreMin: -1, scoreMax: 0 },
  ]) {
    const bands = completeBands();
    const index = bands.findIndex(
      (band) => band.id === "android-sin-informacion"
    );
    bands[index] = { ...bands[index], ...replacement };

    assert.throws(
      () => parseDataCreditoPolicyBands(bands),
      (error) =>
        error instanceof DataCreditoPolicyValidationError &&
        error.issues.some(
          (issue) =>
            issue.includes("debe ser -1") || issue.includes("exactamente -1")
        )
    );
  }
});

test("rechaza huecos que producirian decisiones implicitas", () => {
  const bands = completeBands();
  bands[1] = { ...bands[1], scoreMin: 501 };

  assert.throws(
    () => parseDataCreditoPolicyBands(bands),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some((issue) => issue.includes("sin configurar"))
  );
});

test("rechaza solapes y rangos fuera del score documentado", () => {
  const bands = completeBands();
  bands[1] = { ...bands[1], scoreMin: 499, scoreMax: 1001 };

  assert.throws(
    () => parseDataCreditoPolicyBands(bands),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some((issue) => issue.includes("superponen")) &&
      error.issues.some((issue) => issue.includes("entre 0 y 1000"))
  );
});

test("rechaza una politica que omite una plataforma", () => {
  const androidOnly = completeBands().filter((band) => band.platform === "ANDROID");
  assert.throws(
    () => parseDataCreditoPolicyBands(androidOnly),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.includes("Faltan las bandas de IPHONE")
  );
});

test("valida umbrales Telcos por plataforma y normaliza revisiones historicas", () => {
  assert.equal(
    parseDataCreditoPolicyPriorityRules(undefined, { optional: true }),
    null
  );

  const legacy = parseDataCreditoPolicyPriorityRules({
    telcoDelinquency: {
      enabled: true,
      rejectAboveCop: "2000000",
    },
  });
  assert.deepEqual(legacy, {
    telcoDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: 2_000_000,
        IPHONE: 2_000_000,
      },
    },
  });

  const platformSpecific = parseDataCreditoPolicyPriorityRules({
    telcoDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: 2_000_000,
        IPHONE: "750000",
      },
    },
  });
  assert.deepEqual(platformSpecific, {
    telcoDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: 2_000_000,
        IPHONE: 750_000,
      },
    },
  });

  assert.throws(
    () => parseDataCreditoPolicyPriorityRules(undefined),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some((issue) => issue.includes("regla prioritaria"))
  );
  assert.throws(
    () =>
      parseDataCreditoPolicyPriorityRules({
        telcoDelinquency: {
          enabled: true,
          rejectAboveCop: 2_000_000,
          rejectAboveCopByPlatform: {
            ANDROID: 2_000_000,
            IPHONE: 750_000,
          },
        },
      }),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some((issue) => issue.includes("exactamente una"))
  );
  assert.throws(
    () =>
      parseDataCreditoPolicyPriorityRules({
        telcoDelinquency: {
          enabled: true,
          rejectAboveCopByPlatform: {
            ANDROID: 2_000_000,
          },
        },
      }),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some(
        (issue) => issue.includes("para iPhone") &&
          issue.includes("entre 1 y 100000000")
      )
  );
  assert.throws(
    () =>
      parseDataCreditoPolicyPriorityRules({
        telcoDelinquency: {
          enabled: "si",
          rejectAboveCopByPlatform: {
            ANDROID: 2_000_000.5,
            IPHONE: 750_000,
          },
        },
      }),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some((issue) => issue.includes("habilitada")) &&
      error.issues.some((issue) => issue.includes("para Android"))
  );
  assert.throws(
    () =>
      parseDataCreditoPolicyPriorityRules({
        telcoDelinquency: {
          enabled: true,
          rejectAboveCopByPlatform: {
            ANDROID: 2_000_000,
            IPHONE: 100_000_001,
          },
        },
      }),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some(
        (issue) => issue.includes("para iPhone") &&
          issue.includes("entre 1 y 100000000")
      )
  );
});

test("valida la regla de mora total sin activarla en revisiones históricas", () => {
  const historical = parseDataCreditoPolicyPriorityRules({
    telcoDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: 1_000_000,
        IPHONE: 3_000_000,
      },
    },
  });
  assert.equal("totalDelinquency" in historical, false);
  assert.throws(
    () =>
      parseDataCreditoPolicyPriorityRules(
        {
          telcoDelinquency: historical.telcoDelinquency,
        },
        { requireTotalDelinquency: true }
      ),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some((issue) =>
        issue.toLocaleLowerCase("es-CO").includes("mora vigente total")
      )
  );

  const current = parseDataCreditoPolicyPriorityRules({
    telcoDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: 1_000_000,
        IPHONE: 3_000_000,
      },
    },
    totalDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: "4000000",
        IPHONE: 8_000_000,
      },
    },
  });
  assert.deepEqual(current.totalDelinquency, {
    enabled: true,
    rejectAboveCopByPlatform: {
      ANDROID: 4_000_000,
      IPHONE: 8_000_000,
    },
  });

  for (const totalDelinquency of [
    {
      enabled: false,
      rejectAboveCopByPlatform: { ANDROID: 4_000_000, IPHONE: 8_000_000 },
    },
    {
      enabled: true,
      rejectAboveCopByPlatform: { ANDROID: 0, IPHONE: 8_000_000 },
    },
    {
      enabled: true,
      rejectAboveCopByPlatform: { ANDROID: 4_000_000.5, IPHONE: 8_000_000 },
    },
    {
      enabled: true,
      rejectAboveCopByPlatform: { ANDROID: 4_000_000 },
    },
    {
      enabled: true,
      rejectAboveCopByPlatform: { ANDROID: 4_000_000, IPHONE: 100_000_001 },
    },
  ]) {
    assert.throws(
      () =>
        parseDataCreditoPolicyPriorityRules({
          telcoDelinquency: {
            enabled: true,
            rejectAboveCopByPlatform: {
              ANDROID: 1_000_000,
              IPHONE: 3_000_000,
            },
          },
          totalDelinquency,
        }),
      (error) =>
        error instanceof DataCreditoPolicyValidationError &&
        error.issues.some((issue) =>
          issue.toLocaleLowerCase("es-CO").includes("mora vigente total")
        )
    );
  }
});

test("la mora vigente Telcos usa el umbral estricto de cada plataforma", () => {
  const priorityRules = parseDataCreditoPolicyPriorityRules({
    telcoDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: 2_000_000,
        IPHONE: 750_000,
      },
    },
  });
  const policy = {
    version: 22,
    bands: parseDataCreditoPolicyBands(completeBands()),
    priorityRules,
  };
  const thresholdsByPlatform =
    priorityRules.telcoDelinquency.rejectAboveCopByPlatform;

  for (const platform of ["ANDROID", "IPHONE"]) {
    const threshold = thresholdsByPlatform[platform];
    const lowTelcos = resolveDataCreditoDecision(policy, platform, 900, {
      telcoDelinquentBalanceCop: 100_000,
      telcoDelinquencyInformationAvailable: true,
    });
    assert.ok(lowTelcos);
    assert.equal(lowTelcos.decision, "APROBADO");

    const zeroTelcoDelinquency = resolveDataCreditoDecision(
      policy,
      platform,
      900,
      {
        telcoDelinquentBalanceCop: 0,
        telcoDelinquencyInformationAvailable: true,
      }
    );
    assert.equal(zeroTelcoDelinquency?.decisionRule, "SCORE_BAND");

    const atBoundary = resolveDataCreditoDecision(policy, platform, 900, {
      telcoDelinquentBalanceCop: threshold,
      telcoDelinquencyInformationAvailable: true,
    });
    assert.ok(atBoundary);
    assert.equal(atBoundary.decision, "APROBADO");
    assert.equal(atBoundary.decisionRule, "SCORE_BAND");
    assert.equal(atBoundary.offer.decisionRule, "SCORE_BAND");
    assert.equal(atBoundary.telcoRejectionThresholdCop, threshold);
    assert.equal(
      atBoundary.riskMetricVersion,
      DATACREDITO_RISK_METRIC_VERSION
    );

    const aboveBoundary = resolveDataCreditoDecision(policy, platform, 900, {
      telcoDelinquentBalanceCop: threshold + 1,
      telcoDelinquencyInformationAvailable: true,
    });
    assert.ok(aboveBoundary);
    assert.equal(aboveBoundary.decision, "RECHAZADO");
    assert.equal(
      aboveBoundary.decisionRule,
      "TELCO_DELINQUENCY_THRESHOLD"
    );
    assert.equal(
      aboveBoundary.offer.decisionRule,
      "TELCO_DELINQUENCY_THRESHOLD"
    );
    assert.equal(
      aboveBoundary.offer.telcoRejectionThresholdCop,
      threshold
    );
    assert.equal(
      aboveBoundary.offer.riskMetricVersion,
      "MIDECISOR_PN_MILES_COP_V1"
    );
    assert.equal("telcoDelinquentBalanceCop" in aboveBoundary, false);
    assert.equal("telcoDelinquentBalanceCop" in aboveBoundary.offer, false);

    const telcosNotReported = resolveDataCreditoDecision(
      policy,
      platform,
      900,
      {
        telcoDelinquentBalanceCop: null,
        telcoDelinquencyInformationAvailable: false,
      }
    );
    assert.ok(telcosNotReported);
    assert.equal(telcosNotReported.decision, "APROBADO");
    assert.equal(telcosNotReported.decisionRule, "SCORE_BAND");
  }

  const sameObservedDelinquency = {
    telcoDelinquentBalanceCop: 1_000_000,
    telcoDelinquencyInformationAvailable: true,
  };
  const android = resolveDataCreditoDecision(
    policy,
    "ANDROID",
    900,
    sameObservedDelinquency
  );
  const iphone = resolveDataCreditoDecision(
    policy,
    "IPHONE",
    900,
    sameObservedDelinquency
  );
  assert.equal(android?.decision, "APROBADO");
  assert.equal(android?.telcoRejectionThresholdCop, 2_000_000);
  assert.equal(iphone?.decision, "RECHAZADO");
  assert.equal(iphone?.telcoRejectionThresholdCop, 750_000);
});

test("la mora vigente total usa un umbral estricto por plataforma después de TELCOS", () => {
  const priorityRules = parseDataCreditoPolicyPriorityRules({
    telcoDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: 1_000_000,
        IPHONE: 3_000_000,
      },
    },
    totalDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: 4_000_000,
        IPHONE: 8_000_000,
      },
    },
  });
  const policy = {
    version: 24,
    bands: parseDataCreditoPolicyBands(completeBands()),
    priorityRules,
  };

  for (const platform of ["ANDROID", "IPHONE"]) {
    const threshold =
      priorityRules.totalDelinquency.rejectAboveCopByPlatform[platform];
    const risk = (totalDelinquentBalanceCop) => ({
      telcoDelinquentBalanceCop: 0,
      telcoDelinquencyInformationAvailable: true,
      totalDelinquentBalanceCop,
      totalDelinquencyInformationAvailable: true,
    });

    const belowBoundary = resolveDataCreditoDecision(
      policy,
      platform,
      900,
      risk(threshold - 1)
    );
    assert.equal(belowBoundary?.decision, "APROBADO");
    assert.equal(belowBoundary?.decisionRule, "SCORE_BAND");

    const atBoundary = resolveDataCreditoDecision(
      policy,
      platform,
      900,
      risk(threshold)
    );
    assert.equal(atBoundary?.decision, "APROBADO");
    assert.equal(atBoundary?.decisionRule, "SCORE_BAND");

    const aboveBoundary = resolveDataCreditoDecision(
      policy,
      platform,
      900,
      risk(threshold + 1)
    );
    assert.equal(aboveBoundary?.decision, "RECHAZADO");
    assert.equal(
      aboveBoundary?.decisionRule,
      "TOTAL_DELINQUENCY_THRESHOLD"
    );
    assert.equal(
      aboveBoundary?.offer.totalDelinquencyRejectionThresholdCop,
      threshold
    );
    assert.equal(
      aboveBoundary?.offer.riskMetricVersion,
      DATACREDITO_RISK_METRIC_VERSION
    );
    assert.equal("totalDelinquentBalanceCop" in aboveBoundary, false);
    assert.equal("totalDelinquentBalanceCop" in aboveBoundary.offer, false);
  }

  const bothThresholdsExceeded = resolveDataCreditoDecision(
    policy,
    "ANDROID",
    900,
    {
      telcoDelinquentBalanceCop: 1_000_001,
      telcoDelinquencyInformationAvailable: true,
      totalDelinquentBalanceCop: 4_000_001,
      totalDelinquencyInformationAvailable: true,
    }
  );
  assert.equal(bothThresholdsExceeded?.decision, "RECHAZADO");
  assert.equal(
    bothThresholdsExceeded?.decisionRule,
    "TELCO_DELINQUENCY_THRESHOLD",
    "TELCOS conserva la primera prioridad cuando ambas reglas rechazan"
  );

  const totalBeforeScore = resolveDataCreditoDecision(
    policy,
    "ANDROID",
    100,
    {
      telcoDelinquentBalanceCop: 0,
      telcoDelinquencyInformationAvailable: true,
      totalDelinquentBalanceCop: 4_000_001,
      totalDelinquencyInformationAvailable: true,
    }
  );
  assert.equal(totalBeforeScore?.decision, "RECHAZADO");
  assert.equal(totalBeforeScore?.decisionRule, "TOTAL_DELINQUENCY_THRESHOLD");
});

test("la mora total ausente no se inventa y una métrica informada inválida falla cerrado", () => {
  const policy = {
    version: 25,
    bands: parseDataCreditoPolicyBands(completeBands()),
    priorityRules: parseDataCreditoPolicyPriorityRules({
      telcoDelinquency: {
        enabled: true,
        rejectAboveCopByPlatform: {
          ANDROID: 1_000_000,
          IPHONE: 3_000_000,
        },
      },
      totalDelinquency: {
        enabled: true,
        rejectAboveCopByPlatform: {
          ANDROID: 4_000_000,
          IPHONE: 8_000_000,
        },
      },
    }),
  };
  const telcoAvailable = {
    telcoDelinquentBalanceCop: 0,
    telcoDelinquencyInformationAvailable: true,
  };

  const explicitlyUnavailable = resolveDataCreditoDecision(
    policy,
    "ANDROID",
    900,
    {
      ...telcoAvailable,
      totalDelinquentBalanceCop: null,
      totalDelinquencyInformationAvailable: false,
    }
  );
  assert.equal(explicitlyUnavailable?.decision, "APROBADO");
  assert.equal(explicitlyUnavailable?.decisionRule, "SCORE_BAND");

  for (const totalDelinquentBalanceCop of [
    null,
    -1,
    4_000_000.5,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.equal(
      resolveDataCreditoDecision(policy, "ANDROID", 900, {
        ...telcoAvailable,
        totalDelinquentBalanceCop,
        totalDelinquencyInformationAvailable: true,
      }),
      null
    );
  }

  assert.equal(
    resolveDataCreditoDecision(policy, "ANDROID", 900, {
      ...telcoAvailable,
      totalDelinquentBalanceCop: null,
      totalDelinquencyInformationAvailable: null,
    }),
    null
  );
});

test("Telcos informado con mora invalida falla cerrado y una revision historica usa puntaje", () => {
  const enabledPolicy = {
    version: 23,
    bands: parseDataCreditoPolicyBands(completeBands()),
    priorityRules: parseDataCreditoPolicyPriorityRules({
      telcoDelinquency: { enabled: true, rejectAboveCop: 2_000_000 },
    }),
  };
  for (const riskContext of [
    undefined,
    {},
    {
      telcoDelinquentBalanceCop: null,
      telcoDelinquencyInformationAvailable: null,
    },
    {
      telcoDelinquentBalanceCop: null,
      telcoDelinquencyInformationAvailable: true,
    },
    {
      telcoDelinquentBalanceCop: -1,
      telcoDelinquencyInformationAvailable: true,
    },
    {
      telcoDelinquentBalanceCop: 2_000_000.5,
      telcoDelinquencyInformationAvailable: true,
    },
    {
      telcoDelinquentBalanceCop: Number.MAX_SAFE_INTEGER + 1,
      telcoDelinquencyInformationAvailable: true,
    },
  ]) {
    assert.equal(
      resolveDataCreditoDecision(
        enabledPolicy,
        "ANDROID",
        900,
        riskContext
      ),
      null
    );
  }

  const historicalPolicy = {
    version: 23,
    bands: enabledPolicy.bands,
  };
  const historical = resolveDataCreditoDecision(historicalPolicy, "ANDROID", 900, {
    telcoDelinquentBalanceCop: 9_000_000,
    telcoDelinquencyInformationAvailable: true,
  });
  assert.ok(historical);
  assert.equal(historical.decision, "APROBADO");
  assert.equal(historical.decisionRule, "SCORE_BAND");
  assert.equal(historical.telcoRejectionThresholdCop, null);

  const historicalTelcoOnly = {
    version: 24,
    bands: enabledPolicy.bands,
    priorityRules: parseDataCreditoPolicyPriorityRules({
      telcoDelinquency: {
        enabled: true,
        rejectAboveCopByPlatform: {
          ANDROID: 2_000_000,
          IPHONE: 2_000_000,
        },
      },
    }),
  };
  const withoutSilentTotalRule = resolveDataCreditoDecision(
    historicalTelcoOnly,
    "ANDROID",
    900,
    {
      telcoDelinquentBalanceCop: 0,
      telcoDelinquencyInformationAvailable: true,
      totalDelinquentBalanceCop: 99_000_000,
      totalDelinquencyInformationAvailable: true,
    }
  );
  assert.equal(withoutSilentTotalRule?.decision, "APROBADO");
  assert.equal(withoutSilentTotalRule?.decisionRule, "SCORE_BAND");
  assert.equal(
    withoutSilentTotalRule?.totalDelinquencyRejectionThresholdCop,
    null
  );
});

test("resuelve decision y oferta desde la version exacta de politica", () => {
  const policy = { version: 7, bands: parseDataCreditoPolicyBands(completeBands()) };

  assert.deepEqual(
    resolveDataCreditoDecision(
      policy,
      "ANDROID",
      DATACREDITO_NO_INFORMATION_SCORE
    ),
    {
      decision: "APROBADO",
      offer: {
        initialPaymentPercentage: 40,
        suretyPercentage: 85,
        maxFinancedAmount: 600_000,
        installmentCount: 16,
        maxInstallmentAmount: null,
        policyVersion: 7,
      },
    }
  );
  assert.deepEqual(resolveDataCreditoDecision(policy, "ANDROID", 500), {
    decision: "APROBADO",
    offer: {
      initialPaymentPercentage: 15.5,
      suretyPercentage: 7.25,
      maxFinancedAmount: 1_800_000,
      installmentCount: 16,
      maxInstallmentAmount: null,
      policyVersion: 7,
    },
  });
  assert.deepEqual(resolveDataCreditoDecision(policy, "IPHONE", 699), {
    decision: "RECHAZADO",
    offer: {
      initialPaymentPercentage: 50,
      suretyPercentage: 25,
      maxFinancedAmount: 850_000,
      installmentCount: 24,
      maxInstallmentAmount: 160_000,
      policyVersion: 7,
    },
  });
  assert.equal(resolveDataCreditoDecision(policy, "ANDROID", -2), null);
  assert.equal(resolveDataCreditoDecision(policy, "ANDROID", 1001), null);
});

test("preserva las revisiones históricas y exige una regla expresa para el nuevo rango 951–1000", () => {
  assert.equal(DATACREDITO_LEGACY_MAX_SCORE, 950);
  assert.equal(DATACREDITO_MAX_SCORE, 1000);
  const legacy = completeBands().filter(band => band.scoreMin <= DATACREDITO_LEGACY_MAX_SCORE);
  assert.throws(() => parseDataCreditoPolicyBands(legacy), DataCreditoPolicyValidationError);
  const legacyPolicy = { version: 7, bands: parseDataCreditoPolicyBands(legacy, { allowLegacyCoverage: true }) };
  const newPolicy = { version: 8, bands: parseDataCreditoPolicyBands(completeBands()) };
  for (const platform of ["ANDROID", "IPHONE"]) {
    for (const score of [-1, 0, 499, 500, 699, 700, 950]) {
      const historic = resolveDataCreditoDecision(legacyPolicy, platform, score);
      const current = resolveDataCreditoDecision(newPolicy, platform, score);
      assert.ok(historic);
      assert.deepEqual(current, { ...historic, offer: { ...historic.offer, policyVersion: 8 } });
    }
    for (const score of [951, 1000]) {
      assert.equal(resolveDataCreditoDecision(legacyPolicy, platform, score), null);
      const current = resolveDataCreditoDecision(newPolicy, platform, score);
      assert.equal(current.decision, "APROBADO");
      const expected = platform === "ANDROID"
        ? { initialPaymentPercentage: 0, suretyPercentage: 75, maxFinancedAmount: 2_500_000,
          installmentCount: 16, maxInstallmentAmount: null, policyVersion: 8 }
        : { initialPaymentPercentage: 20, suretyPercentage: 75, maxFinancedAmount: 4_000_000,
          installmentCount: 48, maxInstallmentAmount: 160_000, policyVersion: 8 };
      assert.deepEqual(current.offer, expected);
    }
    assert.equal(resolveDataCreditoDecision(newPolicy, platform, 1001), null);
  }
  const missingDecision = completeBands();
  delete missingDecision.find(band => band.id === "iphone-951-1000").decision;
  assert.throws(() => parseDataCreditoPolicyBands(missingDecision), DataCreditoPolicyValidationError);
  const independentlyRejected = completeBands();
  independentlyRejected.find(band => band.id === "iphone-951-1000").decision = "RECHAZADO";
  const rejectedPolicy = { version: 9, bands: parseDataCreditoPolicyBands(independentlyRejected) };
  assert.equal(resolveDataCreditoDecision(rejectedPolicy, "IPHONE", 950).decision, "APROBADO");
  assert.equal(resolveDataCreditoDecision(rejectedPolicy, "IPHONE", 951).decision, "RECHAZADO");

  const priorityPolicy = { ...newPolicy, priorityRules: parseDataCreditoPolicyPriorityRules({
    telcoDelinquency: { enabled: true, rejectAboveCopByPlatform: { ANDROID: 100_000, IPHONE: 100_000 } },
    totalDelinquency: { enabled: true, rejectAboveCopByPlatform: { ANDROID: 200_000, IPHONE: 200_000 } },
  }) };
  const risk = (telco, total) => ({ telcoDelinquencyInformationAvailable: true, telcoDelinquentBalanceCop: telco,
    totalDelinquencyInformationAvailable: true, totalDelinquentBalanceCop: total });
  for (const platform of ["ANDROID", "IPHONE"]) {
    for (const score of [951, 1000]) {
      assert.equal(resolveDataCreditoDecision(priorityPolicy, platform, score, risk(100_000, 200_000)).decision, "APROBADO");
      assert.equal(resolveDataCreditoDecision(priorityPolicy, platform, score, risk(100_001, 200_001)).decisionRule, "TELCO_DELINQUENCY_THRESHOLD");
      assert.equal(resolveDataCreditoDecision(priorityPolicy, platform, score, risk(100_000, 200_001)).decisionRule, "TOTAL_DELINQUENCY_THRESHOLD");
      assert.equal(resolveDataCreditoDecision(priorityPolicy, platform, score), null);
    }
  }
});

test("una revisión explícita puede fijar fianza de 75% en todas las bandas sin alterar sus demás decisiones y condiciones", () => {
  const previous = { version: 1, bands: parseDataCreditoPolicyBands(
    completeBands().filter(band => band.scoreMin <= 950), { allowLegacyCoverage: true }) };
  const current = { version: 2, bands: parseDataCreditoPolicyBands(
    completeBands().map(band => ({ ...band, suretyPercentage: 75 }))) };
  assert.ok(current.bands.every(band => band.suretyPercentage === 75));
  for (const platform of ["ANDROID", "IPHONE"]) {
    for (let score = -1; score <= 950; score++) {
      const historic = resolveDataCreditoDecision(previous, platform, score);
      assert.deepEqual(resolveDataCreditoDecision(current, platform, score),
        { ...historic, offer: { ...historic.offer, suretyPercentage: 75, policyVersion: 2 } });
    }
    for (const score of [951, 1000]) {
      const approval = resolveDataCreditoDecision(current, platform, score);
      assert.equal(approval.decision, "APROBADO");
      assert.equal(approval.offer.suretyPercentage, 75);
    }
  }
});

test("valida identificadores unicos y porcentajes financieros", () => {
  const bands = completeBands();
  bands[1] = {
    ...bands[1],
    id: bands[0].id,
    initialPaymentPercentage: 101,
    suretyPercentage: -1,
  };

  assert.throws(
    () => parseDataCreditoPolicyBands(bands),
    (error) =>
      error instanceof DataCreditoPolicyValidationError &&
      error.issues.some((issue) => issue.includes("repetido")) &&
      error.issues.some((issue) => issue.includes("cuota inicial")) &&
      error.issues.some((issue) => issue.includes("fianza"))
  );
});

test("exige un tope de credito entero, positivo y acotado por banda", () => {
  for (const maxFinancedAmount of [undefined, 0, -1, 850_000.5, 100_000_001]) {
    const bands = completeBands();
    bands[0] = { ...bands[0], maxFinancedAmount };

    assert.throws(
      () => parseDataCreditoPolicyBands(bands),
      (error) =>
        error instanceof DataCreditoPolicyValidationError &&
        error.issues.some((issue) => issue.includes("credito maximo"))
    );
  }

  const bands = completeBands();
  bands[0] = { ...bands[0], maxFinancedAmount: 100_000_000 };
  assert.equal(
    parseDataCreditoPolicyBands(bands)[1].maxFinancedAmount,
    100_000_000
  );
});

test("aplica la política comercial en 885 y todos sus bordes", () => {
  const policy = {
    version: 21,
    bands: parseDataCreditoPolicyBands(finserCommercialBands()),
  };
  const cases = [
    [[-1], 40, 85, 600_000],
    [[0, 200], 30, 80, 850_000],
    [[201, 400], 20, 75, 1_000_000],
    [[401, 500], 15, 70, 1_200_000],
    [[501, 700], 10, 60, 1_800_000],
    [[701, 800], 5, 40, 2_200_000],
    [[801, 885, 950], 0, 25, 2_500_000],
    [[951, 1000], 7, 30, 2_800_000],
  ];

  for (const platform of ["ANDROID", "IPHONE"]) {
    for (const [scores, initial, surety, maximum] of cases) {
      for (const score of scores) {
        assert.deepEqual(resolveDataCreditoDecision(policy, platform, score), {
          decision: "APROBADO",
          offer: {
            initialPaymentPercentage: initial,
            suretyPercentage: surety,
            maxFinancedAmount: maximum,
            installmentCount:
              platform === "IPHONE"
                ? DATACREDITO_DEFAULT_IPHONE_INSTALLMENT_COUNT
                : DATACREDITO_DEFAULT_ANDROID_INSTALLMENT_COUNT,
            maxInstallmentAmount:
              platform === "IPHONE"
                ? DATACREDITO_DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT
                : null,
            policyVersion: 21,
          },
        });
      }
    }
  }
});
