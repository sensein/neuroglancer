/**
 * @license
 * Copyright 2026 Google Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fetchOk } from "#src/util/http_request.js";

describe("fetchOk retries", () => {
  const url = "https://example.com/chunk";
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  // Answers with each of `statuses` in turn, and then repeats the last one.
  function respondWith(...statuses: number[]) {
    fetchMock.mockImplementation(async () => {
      const status = statuses.length > 1 ? statuses.shift()! : statuses[0];
      return new Response(status === 200 ? "data" : "error", { status });
    });
  }

  // Resolves to the response body, or to the status of the `HttpError`.
  async function run(...args: Parameters<typeof fetchOk>) {
    const result = fetchOk(...args).then(
      (response) => response.text(),
      (error) => error.status ?? error,
    );
    await vi.runAllTimersAsync();
    return result;
  }

  test.each([429, 500, 502, 503, 504])("retries after %d", async (status) => {
    respondWith(status, 200);
    expect(await run(url)).toBe("data");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test.each([
    [400, 1],
    [404, 1],
    [500, 5],
    [501, 1],
    [502, 5],
    [503, 32],
  ])("if %d persists, gives up after %d attempts", async (status, attempts) => {
    respondWith(status);
    expect(await run(url)).toBe(status);
    expect(fetchMock).toHaveBeenCalledTimes(attempts);
  });

  test("counts server errors separately from other transient errors", async () => {
    respondWith(503, 503, 503, 503, 500, 200);
    expect(await run(url)).toBe("data");
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  test.each([
    ["GET", 5],
    ["HEAD", 5],
    ["POST", 1],
    ["PUT", 1],
    ["DELETE", 1],
  ])("if 500 persists, sends %s %d times", async (method, attempts) => {
    respondWith(500);
    expect(await run(url, { method })).toBe(500);
    expect(await run(new Request(url, { method }))).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(2 * attempts);
  });

  test.each([500, 503])(
    "stops waiting after %d when the request is aborted",
    async (status) => {
      respondWith(status);
      const controller = new AbortController();
      const onError = vi.fn<(error: unknown) => void>();
      fetchOk(url, { signal: controller.signal }).catch(onError);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
      controller.abort("reason");
      // Does not advance to the end of the delay.
      await vi.advanceTimersByTimeAsync(0);
      expect(onError).toHaveBeenCalledExactlyOnceWith("reason");
      await vi.runAllTimersAsync();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );
});
