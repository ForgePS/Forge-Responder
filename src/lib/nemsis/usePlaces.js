/**
 * Loads one state's county and city list (src/data/places/<FIPS>.json) when a county or city field needs it.
 * Each state is its own small file, so the app only downloads the states a crew actually charts.
 */
import { useEffect, useState } from "react";
import { placeStatesIn, rememberStatePlaces } from "./places.js";

const loaders = import.meta.glob("../../data/places/*.json", { import: "default" });
const cache = new Map();

/** Promise of { counties, cities } for a state FIPS code, or null when there's no list for it. */
export function loadStatePlaces(stateFips) {
  const loader = loaders[`../../data/places/${stateFips}.json`];
  if (!loader) return Promise.resolve(null);
  if (!cache.has(stateFips)) {
    cache.set(stateFips, loader().then((data) => {
      rememberStatePlaces(stateFips, data);
      return data;
    }, (error) => {
      cache.delete(stateFips);
      throw error;
    }));
  }
  return cache.get(stateFips);
}

/**
 * Loads the county and city lists a report's places need, so print and handoff show names (placeText).
 * `readValue(el)` reads a field's stored value. Never fails: names fall back to the saved codes.
 */
export async function loadPlacesFor(readValue) {
  await Promise.all(placeStatesIn(readValue).map((fips) => loadStatePlaces(fips).catch(() => null)));
}

/** The state's { counties, cities } once loaded; null before that, or when `stateFips` is empty or unknown. */
export function useStatePlaces(stateFips) {
  const [loaded, setLoaded] = useState({ fips: "", data: null });
  useEffect(() => {
    if (!stateFips) return undefined;
    let live = true;
    loadStatePlaces(stateFips).then((data) => live && setLoaded({ fips: stateFips, data })).catch(() => live && setLoaded({ fips: stateFips, data: null }));
    return () => { live = false; };
  }, [stateFips]);
  return loaded.fips === stateFips ? loaded.data : null;
}
