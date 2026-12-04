import assert from "node:assert/strict";
import { test } from "node:test";
import { clientHiddenFromMonth, filterActiveClients, isClientEnded } from "@/lib/client-contract";

test("契約終了月が無いクライアントは、終了していない", () => {
  assert.equal(isClientEnded({ contractEndMonth: null }, "2030-01"), false);
});

test("終了月の翌月（締め作業の月）までは出し、その次の月から出さない", () => {
  const client = { contractEndMonth: "2026-12" };

  assert.equal(isClientEnded(client, "2026-12"), false);
  assert.equal(isClientEnded(client, "2027-01"), false);
  assert.equal(isClientEnded(client, "2027-02"), true);
  assert.equal(clientHiddenFromMonth("2026-12"), "2027-02");
});

test("選択肢には、終了していないクライアントだけを残す", () => {
  const clients = [
    { id: "a", contractEndMonth: null },
    { id: "b", contractEndMonth: "2026-09" },
    { id: "c", contractEndMonth: "2026-11" },
  ];

  assert.deepEqual(
    filterActiveClients(clients, "2026-12").map((client) => client.id),
    ["a", "c"],
  );
});
