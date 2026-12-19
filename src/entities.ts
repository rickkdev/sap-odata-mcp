export const entities = {
  business_partners: {
    service: 'API_BUSINESS_PARTNER/A_BusinessPartner',
    fields: ['BusinessPartner', 'BusinessPartnerFullName', 'BusinessPartnerCategory',
      'OrganizationBPName1', 'SearchTerm1', 'AuthorizationGroup'],
  },
  sales_orders: {
    service: 'API_SALES_ORDER_SRV/A_SalesOrder',
    fields: ['SalesOrder', 'SalesOrderType', 'SoldToParty', 'SalesOrganization', 'DistributionChannel',
      'OrganizationDivision', 'OverallSDProcessStatus', 'TotalNetAmount', 'TransactionCurrency',
      'PurchaseOrderByCustomer'],
  },
  purchase_orders: {
    service: 'API_PURCHASEORDER_PROCESS_SRV/A_PurchaseOrder',
    fields: ['PurchaseOrder', 'PurchaseOrderType', 'CompanyCode', 'PurchasingOrganization',
      'Supplier', 'DocumentCurrency', 'PurchasingProcessingStatus'],
  },
  invoices: {
    service: 'API_SUPPLIERINVOICE_PROCESS_SRV/A_SupplierInvoice',
    fields: ['SupplierInvoice', 'FiscalYear', 'CompanyCode', 'InvoicingParty', 'DocumentCurrency',
      'InvoiceGrossAmount', 'SupplierInvoiceStatus'],
  },
  stock_levels: {
    service: 'API_MATERIAL_STOCK_SRV/A_MatlStkInAcctMod',
    fields: ['Material', 'Plant', 'StorageLocation', 'InventoryStockType', 'MaterialBaseUnit',
      'MatlWrhsStkQtyInMatlBaseUnit'],
  },
} as const;

export type Entity = keyof typeof entities;
export const entityNames = Object.keys(entities) as Entity[];
export type Row = Record<string, unknown>;

const decimalFields: Partial<Record<Entity, readonly string[]>> = {
  sales_orders: ['TotalNetAmount'],
  invoices: ['InvoiceGrossAmount'],
  stock_levels: ['MatlWrhsStkQtyInMatlBaseUnit'],
};

export function isDecimalField(entity: Entity, field: string) {
  return decimalFields[entity]?.includes(field) ?? false;
}

export function sandboxPath(entity: Entity, version: 'v2' | 'v4') {
  const prefix = version === 'v2' ? '/sap/opu/odata/sap/' : '/odata/v4/';
  return prefix + entities[entity].service;
}

export const sandboxWritePaths = {
  draft: '/sandbox/sales-order-drafts',
  status: '/sandbox/sales-order-status',
} as const;
