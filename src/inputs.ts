import { z } from 'zod';

const field = z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/).max(80);
export const operators = ['eq', 'ne', 'gt', 'ge', 'lt', 'le'] as const;
export const readInput = z.strictObject({
  top: z.number().int().positive().max(1000).optional(),
  skip: z.number().int().nonnegative().max(100000).optional(),
  select: z.array(field).min(1).max(25).optional(),
  orderBy: z.strictObject({ field, direction: z.enum(['asc', 'desc']).default('asc') }).optional(),
  filters: z.array(z.strictObject({
    field,
    op: z.enum(operators),
    value: z.union([z.string().max(160), z.number().finite(), z.boolean()]),
  })).max(10).optional(),
});
export type ReadInput = z.output<typeof readInput>;

const sapId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/).max(40);
const draftItem = z.strictObject({
  Material: sapId,
  RequestedQuantity: z.number().positive().max(100000),
  RequestedQuantityUnit: sapId,
});

export const draftInput = z.strictObject({
  SoldToParty: sapId,
  SalesOrganization: sapId,
  SalesOrderType: sapId,
  DistributionChannel: sapId,
  OrganizationDivision: sapId,
  PurchaseOrderByCustomer: z.string().min(1).max(35).optional(),
  Items: z.array(draftItem).min(1).max(50),
});

export const statusInput = z.strictObject({
  SalesOrder: sapId,
  status: z.enum(['blocked', 'open']),
});

export const writePayloadFields = [
  ...Object.keys(draftInput.shape), ...Object.keys(draftItem.shape), ...Object.keys(statusInput.shape),
];

export const operationInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('draft'), payload: draftInput }),
  z.strictObject({ kind: z.literal('status'), payload: statusInput }),
]);
export type Operation = z.output<typeof operationInput>;
export type WriteKind = Operation['kind'];
