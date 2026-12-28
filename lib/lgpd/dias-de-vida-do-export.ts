/**
 * How long the generated export files exist. The database removes them after
 * this (fn_lgpd_tratar_apagamentos, migration 9815); no link outlives it.
 */
export const DIAS_DE_VIDA_DO_EXPORT = 7;
