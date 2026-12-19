import type { Entity, Row } from '../entities.js';

export const fixtures: Record<Entity, Row[]> = {
  business_partners: [
    { BusinessPartner: '1000001', BusinessPartnerCategory: '2', BusinessPartnerFullName: 'Schäfer Antriebstechnik GmbH', OrganizationBPName1: 'Schäfer Antriebstechnik GmbH', SearchTerm1: 'SCHAEFER', AuthorizationGroup: 'DE01' },
    { BusinessPartner: '1000002', BusinessPartnerCategory: '2', BusinessPartnerFullName: 'Hofmann Präzisionsteile KG', OrganizationBPName1: 'Hofmann Präzisionsteile KG', SearchTerm1: 'HOFMANN', AuthorizationGroup: 'DE02' },
    { BusinessPartner: '1000003', BusinessPartnerCategory: '2', BusinessPartnerFullName: "O'Neills Werkzeugbau GmbH", OrganizationBPName1: "O'Neills Werkzeugbau GmbH", SearchTerm1: 'ONEILL', AuthorizationGroup: 'DE01' },
  ],
  sales_orders: [
    { SalesOrder: '5000000010', SalesOrderType: 'OR', SoldToParty: '1000001', SalesOrganization: 'DE10', DistributionChannel: '10', OrganizationDivision: '00', OverallSDProcessStatus: 'A', TotalNetAmount: '12980.00', TransactionCurrency: 'EUR', PurchaseOrderByCustomer: 'SCH-2026-042' },
    { SalesOrder: '5000000011', SalesOrderType: 'OR', SoldToParty: '1000003', SalesOrganization: 'DE10', DistributionChannel: '10', OrganizationDivision: '00', OverallSDProcessStatus: 'B', TotalNetAmount: '4820.50', TransactionCurrency: 'EUR', PurchaseOrderByCustomer: 'ONE-2026-015' },
  ],
  purchase_orders: [
    { PurchaseOrder: '4500000090', PurchaseOrderType: 'NB', CompanyCode: 'DE01', PurchasingOrganization: 'DE10', Supplier: '1000002', DocumentCurrency: 'EUR', PurchasingProcessingStatus: '05' },
    { PurchaseOrder: '4500000091', PurchaseOrderType: 'NB', CompanyCode: 'DE01', PurchasingOrganization: 'DE10', Supplier: '1000003', DocumentCurrency: 'EUR', PurchasingProcessingStatus: '02' },
  ],
  invoices: [
    { SupplierInvoice: '5100000001', FiscalYear: '2026', CompanyCode: 'DE01', InvoicingParty: '1000002', DocumentCurrency: 'EUR', InvoiceGrossAmount: '5426.40', SupplierInvoiceStatus: '5' },
    { SupplierInvoice: '5100000002', FiscalYear: '2026', CompanyCode: 'DE01', InvoicingParty: '1000003', DocumentCurrency: 'EUR', InvoiceGrossAmount: '1255.45', SupplierInvoiceStatus: 'A' },
  ],
  stock_levels: [
    { Material: 'WELLE-25', Plant: 'DE01', StorageLocation: '0001', InventoryStockType: '01', MaterialBaseUnit: 'ST', MatlWrhsStkQtyInMatlBaseUnit: '480.000' },
    { Material: 'LAGER-6205', Plant: 'DE01', StorageLocation: '0001', InventoryStockType: '01', MaterialBaseUnit: 'ST', MatlWrhsStkQtyInMatlBaseUnit: '1200.000' },
    { Material: 'WELLE-25', Plant: 'DE02', StorageLocation: '0001', InventoryStockType: '01', MaterialBaseUnit: 'ST', MatlWrhsStkQtyInMatlBaseUnit: '75.000' },
  ],
};
