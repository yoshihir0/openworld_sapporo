/**
 * Every map is a 2 km square somewhere in Japan, kept in public/maps/<id>/ and listed in maps/index.json.
 * ?cell=<id>&name=<name> in the address picks one.
 */
export interface Place {
  id: string; // p<latitude x 1e5>_<longitude x 1e5>, as tools/cells.py reads it
  name: string;
  lat: number;
  lon: number;
}
export const PLACE_SIZE = 2000; // metres, both ways
/** An address cut into city (and ward) and town, to be written under one another. */
export const addressLines = (name: string) =>
  /^(.*?[区郡]|.*?市(?!市))?(.*)$/.exec(name)!.slice(1).filter(Boolean);
/** Set by tools/make_public.py: the one map (as JSON) of a copy for the web, which must not name the home maps. */
const ONLY: string | undefined = import.meta.env.VITE_PUBLIC_MAP;
/** The map played when the address names none. */
export const DEFAULT: Place = ONLY ? JSON.parse(ONLY) : { id: 'p4305393_14134634', name: '札幌市中央区大通西', lat: 43.05393, lon: 141.34634 };
/**
 * The point the lattice of 2 km squares is counted from, and the latitude the width of its columns is worked out at.
 * The ids of the maps already saved depend on both (a copy for the web has only its own map and counts from there).
 */
export const ORIGIN: { lat: number; lon: number } = ONLY ? DEFAULT : { lat: 35.4628691550829, lon: 139.64143259623168 };
const BAND_LAT = ONLY ? DEFAULT.lat : 35.3546830750252;
const PLACE_ID = /^p\d{7}_\d{8}$/; // latitude and longitude x 1e5, as tools/cells.py reads it
/**
 * The 2 km lattice over Japan the maps are picked on: rows 2 km apart, counted from ORIGIN, each
 * cut into 2 km squares. squareAt gives the middle of the square (lat, lon) is in.
 */
export const latticeLat = (row: number) => ORIGIN.lat + (row * PLACE_SIZE) / 110920;
/** Degrees of longitude in 2 km. One value per band of a degree of latitude, so the columns line up within it. */
export const latticeStep = (lat: number) => {
  const band = BAND_LAT + Math.round(lat - BAND_LAT);
  return PLACE_SIZE / (111320 * Math.cos((band * Math.PI) / 180));
};
export function squareAt(lat: number, lon: number) {
  const row = latticeLat(Math.round(((lat - ORIGIN.lat) * 110920) / PLACE_SIZE)), step = latticeStep(row);
  return { lat: row, lon: ORIGIN.lon + Math.round((lon - ORIGIN.lon) / step) * step };
}
export const placeId = (lat: number, lon: number) => `p${Math.round(lat * 1e5)}_${Math.round(lon * 1e5)}`;

const query = new URLSearchParams(location.search);
const asked = query.get('cell') ?? '';
export const CELL_ID: string = PLACE_ID.test(asked) ? asked : DEFAULT.id;
export const CELL_NAME: string = CELL_ID === DEFAULT.id ? DEFAULT.name : (query.get('name') ?? 'ダウンロードした場所');

/** Folder of a map's files, relative to the site root. */
export const cellDir = (id = CELL_ID) => `maps/${id}/`;

/** The current address with another map in it. */
export function cellUrl(id: string, name = '') {
  const u = new URL(location.href);
  u.searchParams.delete('cell');
  u.searchParams.delete('name');
  u.searchParams.delete('enter');
  if (id !== DEFAULT.id) {
    u.searchParams.set('cell', id);
    if (name) u.searchParams.set('name', name);
  }
  return u.toString();
}
