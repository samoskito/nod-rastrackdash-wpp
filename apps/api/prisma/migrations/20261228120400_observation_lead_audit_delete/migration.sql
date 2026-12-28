-- Um lead "Em observação" nunca foi enviado e o dono pode apagá-lo em Leads,
-- mesmo depois de uma regra ter sido avaliada. A auditoria continua somente de
-- inclusão: alterar é sempre recusado, e apagar só passa quando a decisão é de
-- um lead observationOnly do mesmo workspace. Lead de produção segue travado.
CREATE OR REPLACE FUNCTION "wpptrack_forbid_provider_conversion_decision_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND OLD."leadId" IS NOT NULL AND EXISTS (
    SELECT 1
    FROM "Lead" l
    WHERE l."id" = OLD."leadId"
      AND l."workspaceId" = OLD."leadWorkspaceId"
      AND l."workspaceId" = OLD."workspaceId"
      AND l."observationOnly" = TRUE
  ) THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION
    'ProviderConversionDecisionAudit is append-only; create a new version';
END;
$function$;
