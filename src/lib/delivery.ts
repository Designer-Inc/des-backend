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

// shortcut: Nova Poshta is a fixed demo directory and tariff until a test API
// key exists; replace with the real adapter when the contract is wired (STUBS.md).
export const DELIVERY_STUB_MINOR = 8000;

export const DELIVERY_CITIES: DeliveryCity[] = [
  { id: "city-kyiv", name: "Київ", area: "Київська" },
  { id: "city-lviv", name: "Львів", area: "Львівська" },
  { id: "city-odesa", name: "Одеса", area: "Одеська" }
];

export const DELIVERY_WAREHOUSES: DeliveryWarehouse[] = DELIVERY_CITIES.flatMap(
  (city, cityIndex) => [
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
      id: `${city.id}-locker-1`,
      name: "Поштомат №1",
      address: `${city.name}, ТЦ ${["Ocean Plaza", "Forum", "City Center"][cityIndex]}`,
      type: "parcel_locker" as const,
      cityId: city.id
    }
  ]
);

export function deliveryQuote(cityId: string, warehouseId: string) {
  const warehouse = DELIVERY_WAREHOUSES.find(
    (item) => item.id === warehouseId && item.cityId === cityId
  );
  if (!warehouse) return null;

  return {
    cityId,
    warehouseId,
    deliveryMinor: DELIVERY_STUB_MINOR,
    currency: "UAH",
    estimatedDaysMin: 1,
    estimatedDaysMax: 3
  };
}
