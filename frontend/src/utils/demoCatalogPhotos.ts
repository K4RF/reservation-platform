export const demoCatalogPhotos = {
  accommodation: '/__catalog-demo/demo-stay.png',
  room: '/__catalog-demo/demo-room.png',
} as const

export type DemoCatalogPhotoKind = keyof typeof demoCatalogPhotos
