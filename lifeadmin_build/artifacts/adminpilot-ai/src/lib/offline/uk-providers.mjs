// Common UK providers offered as one-tap suggestions for the provider field.
// Names only: no logos or provider wording. Customers can always type any name.
const presets = {
  electricity: ["British Gas", "Octopus Energy", "EDF", "E.ON Next", "OVO", "Scottish Power"],
  gas: ["British Gas", "Octopus Energy", "EDF", "E.ON Next", "OVO", "Scottish Power"],
  dual_fuel: ["British Gas", "Octopus Energy", "EDF", "E.ON Next", "OVO", "Scottish Power"],
  water: ["Thames Water", "Severn Trent", "United Utilities", "Yorkshire Water", "Anglian Water", "Welsh Water", "Scottish Water"],
  sewerage: ["Thames Water", "Severn Trent", "United Utilities", "Yorkshire Water", "Anglian Water", "Welsh Water", "Scottish Water"],
  water_sewerage: ["Thames Water", "Severn Trent", "United Utilities", "Yorkshire Water", "Anglian Water", "Welsh Water", "Scottish Water"],
  broadband: ["BT", "Sky", "Virgin Media", "TalkTalk", "Vodafone", "Plusnet"],
  landline: ["BT", "Sky", "Virgin Media", "TalkTalk"],
  mobile: ["EE", "O2", "Vodafone", "Three", "giffgaff", "Tesco Mobile"],
  tv_package: ["Sky", "Virgin Media", "NOW"],
  tv_licence: ["TV Licensing"],
  video_music: ["Netflix", "Spotify", "Disney+", "Amazon Prime Video", "Apple Music", "YouTube Premium"],
};

/** Suggested providers for a bill type, or none outside the UK. */
export function ukProviderPresets(billTypeId, country) {
  if (country && country !== "United Kingdom") return [];
  return presets[billTypeId] || [];
}
