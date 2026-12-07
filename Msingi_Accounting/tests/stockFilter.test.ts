import test from "node:test"; import assert from "node:assert/strict";
import { filterStock, categoriesOf, pageOf, stockStatus } from "../src/stockFilter.ts";
const it = (name: string, category: string, q: number, r: number, code = "") => ({ name, category, code, qty_milli: q * 1000, reorder_milli: r * 1000 });
const L = [it("Rice 1kg", "Food", 50, 10, "R1"), it("Sugar", "Food", 5, 10), it("Soap", "Home", 0, 5), it("Pen", "", 20, 0)];
test("status", () => { assert.equal(stockStatus(L[0]), "in"); assert.equal(stockStatus(L[1]), "low"); assert.equal(stockStatus(L[2]), "out"); assert.equal(stockStatus(L[3]), "in"); });
test("category and uncategorised", () => { assert.deepEqual(filterStock(L, { category: "Food" }).map(i => i.name), ["Rice 1kg", "Sugar"]); assert.deepEqual(filterStock(L, { category: "__none" }).map(i => i.name), ["Pen"]); assert.equal(filterStock(L, {}).length, 4); });
test("low includes out; out and in are exact", () => { assert.deepEqual(filterStock(L, { status: "low" }).map(i => i.name), ["Sugar", "Soap"]); assert.deepEqual(filterStock(L, { status: "out" }).map(i => i.name), ["Soap"]); assert.deepEqual(filterStock(L, { status: "in" }).map(i => i.name), ["Rice 1kg", "Pen"]); });
test("search name, category, code; combined", () => { assert.deepEqual(filterStock(L, { q: "r1" }).map(i => i.name), ["Rice 1kg"]); assert.deepEqual(filterStock(L, { q: "home" }).map(i => i.name), ["Soap"]); assert.deepEqual(filterStock(L, { q: "s", category: "Food", status: "low" }).map(i => i.name), ["Sugar"]); });
test("categories and paging", () => { assert.deepEqual(categoriesOf(L), ["Food", "Home"]); const p = pageOf([1, 2, 3, 4, 5], 2); assert.deepEqual(p, { rows: [1, 2], hidden: 3 }); assert.equal(pageOf([1], 25).hidden, 0); });
