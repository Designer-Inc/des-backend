export type DeliveryMethodId = "branch" | "parcel_locker" | "courier";

export interface DeliveryMethod {
  id: DeliveryMethodId;
  name: string;
  priceMinor: number;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
}

export interface DeliveryCity {
  id: string;
  name: string;
  area: string | null;
}

export interface DeliveryWarehouse {
  id: string;
  name: string;
  address: string;
  type: "branch" | "parcel_locker";
  cityId: string;
}

// shortcut: Nova Poshta is a fixed demo directory and tariff table until a test
// API key exists; replace with the real adapter when the contract is wired
// (STUBS.md). Prices are flat per method, not by weight or distance.
export const DELIVERY_METHODS: DeliveryMethod[] = [
  { id: "branch", name: "У відділення", priceMinor: 8000, estimatedDaysMin: 1, estimatedDaysMax: 3 },
  { id: "parcel_locker", name: "У поштомат", priceMinor: 6000, estimatedDaysMin: 1, estimatedDaysMax: 3 },
  { id: "courier", name: "Курʼєром на адресу", priceMinor: 14000, estimatedDaysMin: 1, estimatedDaysMax: 2 }
];

/** Branch tariff, kept as the default demo price. */
export const DELIVERY_STUB_MINOR = 8000;

export const DELIVERY_CITIES: DeliveryCity[] = [
  { id: "city-kyiv", name: "Київ", area: "Київська" },
  { id: "city-lviv", name: "Львів", area: "Львівська" },
  { id: "city-odesa", name: "Одеса", area: "Одеська" },
  { id: "city-kharkiv", name: "Харків", area: "Харківська" },
  { id: "city-dnipro", name: "Дніпро", area: "Дніпропетровська" },
  { id: "city-zaporizhzhia", name: "Запоріжжя", area: "Запорізька" },
  { id: "city-vinnytsia", name: "Вінниця", area: "Вінницька" },
  { id: "city-poltava", name: "Полтава", area: "Полтавська" },
  { id: "city-chernivtsi", name: "Чернівці", area: "Чернівецька" },
  { id: "city-ivano-frankivsk", name: "Івано-Франківськ", area: "Івано-Франківська" },
  { id: "city-ternopil", name: "Тернопіль", area: "Тернопільська" },
  { id: "city-khmelnytskyi", name: "Хмельницький", area: "Хмельницька" },
  { id: "city-zhytomyr", name: "Житомир", area: "Житомирська" },
  { id: "city-rivne", name: "Рівне", area: "Рівненська" },
  { id: "city-lutsk", name: "Луцьк", area: "Волинська" },
  { id: "city-uzhhorod", name: "Ужгород", area: "Закарпатська" },
  { id: "city-cherkasy", name: "Черкаси", area: "Черкаська" },
  { id: "city-chernihiv", name: "Чернігів", area: "Чернігівська" },
  { id: "city-sumy", name: "Суми", area: "Сумська" },
  { id: "city-mykolaiv", name: "Миколаїв", area: "Миколаївська" },
  { id: "city-kropyvnytskyi", name: "Кропивницький", area: "Кіровоградська" }
];

export const DELIVERY_WAREHOUSES: DeliveryWarehouse[] = DELIVERY_CITIES.flatMap((city) => [
  {
    id: `${city.id}-branch-1`,
    name: "Відділення №1",
    address: `${city.name}, вул. Центральна, 1`,
    type: "branch" as const,
    cityId: city.id
  },
  {
    id: `${city.id}-branch-2`,
    name: "Відділення №2",
    address: `${city.name}, вул. Соборна, 12`,
    type: "branch" as const,
    cityId: city.id
  },
  {
    id: `${city.id}-branch-3`,
    name: "Відділення №3",
    address: `${city.name}, просп. Незалежності, 45`,
    type: "branch" as const,
    cityId: city.id
  },
  {
    id: `${city.id}-locker-1`,
    name: "Поштомат №1",
    address: `${city.name}, вул. Шевченка, 7 (супермаркет)`,
    type: "parcel_locker" as const,
    cityId: city.id
  },
  {
    id: `${city.id}-locker-2`,
    name: "Поштомат №2",
    address: `${city.name}, вул. Героїв Майдану, 20 (АЗС)`,
    type: "parcel_locker" as const,
    cityId: city.id
  }
]);

/** A city typed by the buyer that is not in the demo directory. */
export const CUSTOM_CITY_PREFIX = "custom:";
const CUSTOM_CITY = /^custom:\S.{0,79}$/u;
/** Any branch or locker by its number, valid in every city. */
const NUMBERED_POINT = /^(branch|parcel_locker):([1-9]\d{0,4})$/;
export const COURIER_WAREHOUSE_ID = "courier";
/** Branch ids used by des-docs seed orders (`wh-1`), read as a numbered branch. */
const SEED_BRANCH = /^wh-([1-9]\d{0,4})$/;

export function isKnownCity(cityId: string): boolean {
  return DELIVERY_CITIES.some((city) => city.id === cityId);
}

export function isValidCityId(cityId: string): boolean {
  return isKnownCity(cityId) || CUSTOM_CITY.test(cityId);
}

export interface ResolvedDelivery {
  method: DeliveryMethod;
  /** Directory warehouse, when one was picked from the list. */
  warehouse: DeliveryWarehouse | null;
}

function methodById(id: DeliveryMethodId): DeliveryMethod {
  return DELIVERY_METHODS.find((method) => method.id === id) as DeliveryMethod;
}

/**
 * Accepts a directory warehouse of a known city, a numbered branch or locker
 * (`branch:12`, `parcel_locker:3`) or `courier` for any valid city.
 */
export function resolveDelivery(cityId: string, warehouseId: string): ResolvedDelivery | null {
  if (!isValidCityId(cityId)) return null;

  if (warehouseId === COURIER_WAREHOUSE_ID) {
    return { method: methodById("courier"), warehouse: null };
  }

  const numbered = NUMBERED_POINT.exec(warehouseId);
  if (numbered) {
    return { method: methodById(numbered[1] as DeliveryMethodId), warehouse: null };
  }

  if (SEED_BRANCH.test(warehouseId)) {
    return { method: methodById("branch"), warehouse: null };
  }

  const warehouse = DELIVERY_WAREHOUSES.find(
    (item) => item.id === warehouseId && item.cityId === cityId
  );
  if (!warehouse) return null;
  return { method: methodById(warehouse.type), warehouse };
}

export function deliveryQuote(cityId: string, warehouseId: string, now: Date = new Date()) {
  const resolved = resolveDelivery(cityId, warehouseId);
  if (!resolved) return null;

  const eta = deliveryEta(now, resolved.method.estimatedDaysMax);
  return {
    cityId,
    warehouseId,
    method: resolved.method.id,
    deliveryMinor: resolved.method.priceMinor,
    currency: "UAH",
    estimatedDaysMin: resolved.method.estimatedDaysMin,
    estimatedDaysMax: resolved.method.estimatedDaysMax,
    estimatedDeliveryDate: eta.estimatedDeliveryDate,
    arrivesBeforeNewYear: eta.arrivesBeforeNewYear
  };
}

// --- Holiday ETA ("Встигнемо до свят?") ---------------------------------

/** Print shop lead time in business days (Mon-Fri) before handing to the carrier. */
export const PRODUCTION_LEAD_BUSINESS_DAYS = 2;
const KYIV_TZ = "Europe/Kyiv";
const kyivDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: KYIV_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

/** Calendar date (YYYY-MM-DD) of an instant in Kyiv. */
export function kyivDate(now: Date): string {
  return kyivDateFormat.format(now);
}

// Calendar dates are handled as UTC midnights so day arithmetic has no DST jumps.
function parseDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

function formatDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Moves forward by `count` days that satisfy `counts`, starting the day after `from`. */
function addCountedDays(from: Date, count: number, counts: (weekday: number) => boolean): Date {
  const date = new Date(from);
  let left = count;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (counts(date.getUTCDay())) left -= 1;
  }
  return date;
}

const isBusinessDay = (weekday: number) => weekday !== 0 && weekday !== 6;
/** Nova Poshta delivers Monday to Saturday. */
const isCarrierDay = (weekday: number) => weekday !== 0;

/** Estimated delivery date for an order placed on a Kyiv calendar day. */
export function estimateDeliveryDay(orderDay: string, estimatedDaysMax: number): string {
  const produced = addCountedDays(parseDay(orderDay), PRODUCTION_LEAD_BUSINESS_DAYS, isBusinessDay);
  return formatDay(addCountedDays(produced, estimatedDaysMax, isCarrierDay));
}

export interface DeliveryEta {
  /** YYYY-MM-DD in Europe/Kyiv. */
  estimatedDeliveryDate: string;
  /** Delivery date is on or before Dec 31 of the year the order is placed (Kyiv). */
  arrivesBeforeNewYear: boolean;
}

/**
 * Latest delivery estimate: production lead time in business days, then the
 * carrier's slowest estimate counted without Sundays.
 */
export function deliveryEta(now: Date, estimatedDaysMax: number): DeliveryEta {
  const today = kyivDate(now);
  const estimatedDeliveryDate = estimateDeliveryDay(today, estimatedDaysMax);
  return {
    estimatedDeliveryDate,
    arrivesBeforeNewYear: estimatedDeliveryDate <= `${today.slice(0, 4)}-12-31`
  };
}

/**
 * Last Kyiv order date that still arrives by Dec 31 with the slowest standard
 * method. Only defined in December; null for the rest of the year. The date may
 * already be in the past late in the month.
 */
export function newYearOrderDeadline(now: Date): string | null {
  const today = kyivDate(now);
  if (today.slice(5, 7) !== "12") return null;

  const newYearEve = `${today.slice(0, 4)}-12-31`;
  const slowest = Math.max(...DELIVERY_METHODS.map((method) => method.estimatedDaysMax));
  const day = parseDay(newYearEve);
  while (estimateDeliveryDay(formatDay(day), slowest) > newYearEve) {
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return formatDay(day);
}
