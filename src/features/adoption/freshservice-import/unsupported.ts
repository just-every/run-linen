export const reportOnlyLists = {
  'assets-json': {key:'assets',kind:'asset',reason:'Freshservice asset types, assignments and custody cannot be restored through this door'},
  'groups-json': {key:'groups',kind:'group',reason:'Freshservice group membership and routing cannot be granted by a saved export'},
  'departments-json': {key:'departments',kind:'department',reason:'Freshservice department access and relationships have no reviewed native mapping'},
  'service-items-json': {key:'service_items',kind:'serviceItem',reason:'Freshservice catalog visibility, forms, and fulfillment rules have no reviewed native mapping'},
} as const;

export function reportOnlyList(format:string) {
  return Object.hasOwn(reportOnlyLists,format) ? reportOnlyLists[format as keyof typeof reportOnlyLists] : undefined;
}
