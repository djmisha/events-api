import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { enqueueCityRefresh } from "../cityRefreshQueue";

// CommonJS export so tests can stub the job the queue calls.
// eslint-disable-next-line @typescript-eslint/no-require-imports, global-require
const fetchPartnerData = require("../../jobs/fetchPartnerData") as {
  execute: (cityId: number, cityName: string) => Promise<void>;
};

const originalExecute = fetchPartnerData.execute;
const realNow = Date.now.bind(Date);

let nextCityId = 10_000;
let executeCalls: Array<{ cityId: number; cityName: string }> = [];
let executeImpl: (
  cityId: number,
  cityName: string
) => Promise<void> = async () => undefined;
let fakeNow: number | null = null;
let stubsInstalled = false;

function delay(ms = 0): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000
): Promise<void> {
  const start = realNow();
  while (!predicate()) {
    if (realNow() - start > timeoutMs) {
      throw new Error("timed out waiting for city refresh queue");
    }
    await delay(5);
  }
}

function allocCity(): number {
  nextCityId += 1;
  return nextCityId;
}

function installStubs(): void {
  if (stubsInstalled) return;
  fetchPartnerData.execute = function stubExecute(cityId, cityName) {
    return executeImpl(cityId, cityName);
  };
  Date.now = function stubNow() {
    return fakeNow === null ? realNow() : fakeNow;
  };
  stubsInstalled = true;
}

function resetStubs(): void {
  executeCalls = [];
  fakeNow = null;
  executeImpl = async (cityId, cityName) => {
    executeCalls.push({ cityId, cityName });
  };
}

function restoreStubs(): void {
  fetchPartnerData.execute = originalExecute;
  Date.now = realNow;
  stubsInstalled = false;
}

function failingRefreshCount(cityId: number): number {
  return executeCalls.filter((call) => call.cityId === cityId).length;
}

describe("city refresh queue", () => {
  it("dedupes concurrent refreshes for the same city", async () => {
    installStubs();
    resetStubs();
    const cityId = allocCity();
    let release: () => void = () => undefined;
    const hang = new Promise<void>((resolve) => {
      release = resolve;
    });
    executeImpl = async (id, cityName) => {
      executeCalls.push({ cityId: id, cityName });
      await hang;
    };

    try {
      enqueueCityRefresh(cityId, "chicago");
      enqueueCityRefresh(cityId, "chicago");
      enqueueCityRefresh(cityId, "chicago");

      await waitFor(() => executeCalls.length === 1);
      await delay(20);
      assert.equal(executeCalls.length, 1);

      release();
      await waitFor(() => executeCalls.length === 1);
      await delay(20);
      assert.equal(executeCalls.length, 1);
    } finally {
      restoreStubs();
    }
  });

  it("runs different cities one at a time", async () => {
    installStubs();
    resetStubs();
    const cityA = allocCity();
    const cityB = allocCity();
    let concurrent = 0;
    let maxConcurrent = 0;
    const order: number[] = [];

    executeImpl = async (cityId, cityName) => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      order.push(cityId);
      executeCalls.push({ cityId, cityName });
      await delay(30);
      concurrent -= 1;
    };

    try {
      enqueueCityRefresh(cityA, "chicago");
      enqueueCityRefresh(cityB, "denver");

      await waitFor(() => executeCalls.length === 2);
      assert.equal(maxConcurrent, 1);
      assert.deepEqual(order, [cityA, cityB]);
    } finally {
      restoreStubs();
    }
  });

  it("backs off for 30 minutes after a thrown refresh and continues", async () => {
    installStubs();
    resetStubs();
    const failingCity = allocCity();
    const otherCity = allocCity();
    fakeNow = 1_700_000_000_000;

    executeImpl = async (cityId, cityName) => {
      executeCalls.push({ cityId, cityName });
      if (cityId === failingCity) {
        throw new Error("refresh exploded");
      }
    };

    try {
      enqueueCityRefresh(failingCity, "chicago");
      enqueueCityRefresh(otherCity, "denver");
      await waitFor(() => executeCalls.length === 2);
      assert.deepEqual(
        executeCalls.map((call) => call.cityId),
        [failingCity, otherCity]
      );

      enqueueCityRefresh(failingCity, "chicago");
      await delay(30);
      assert.equal(failingRefreshCount(failingCity), 1);

      fakeNow += 30 * 60 * 1000;
      enqueueCityRefresh(failingCity, "chicago");
      await waitFor(() => failingRefreshCount(failingCity) === 2);
    } finally {
      restoreStubs();
    }
  });
});
