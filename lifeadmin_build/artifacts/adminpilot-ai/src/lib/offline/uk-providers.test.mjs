import test from "node:test";
import assert from "node:assert/strict";
import { ukProviderPresets } from "./uk-providers.mjs";
import { billGroups } from "./bill-picker.mjs";

test("provider presets follow the bill type and stay UK-only", () => {
  assert.ok(ukProviderPresets("electricity", "").includes("Octopus Energy"));
  assert.ok(ukProviderPresets("broadband", "United Kingdom").includes("BT"));
  assert.deepEqual(ukProviderPresets("broadband", "Canada"), []);
  assert.deepEqual(ukProviderPresets("rent", ""), []);
});

test("every preset key is a real bill type and names are unique per type", () => {
  const typeIds = new Set(billGroups.flatMap(group => group.types.map(type => type.id)));
  for (const id of ["electricity", "gas", "dual_fuel", "water", "sewerage", "water_sewerage", "broadband", "landline", "mobile", "tv_package", "tv_licence", "video_music"]) {
    assert.ok(typeIds.has(id), id);
    const names = ukProviderPresets(id, "");
    assert.equal(new Set(names).size, names.length, id);
  }
});
