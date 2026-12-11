import Link from "next/link";
import { KinboxScriptGuide } from "./kinbox-script-guide";

/**
 * Painel do Kinbox no hub de Integrações. O Kinbox não tem conexão própria:
 * a regra (uma por evento) gera a URL que a automação do Kinbox chama.
 * `?nova=automation_kinbox` abre o fluxo de nova regra já no Kinbox. O script
 * mostrado aqui é o de Compra, só para o aluno ver os passos; o script de cada
 * regra fica em Conversões > Gerenciar.
 */
export function KinboxHubPanel({ ruleCount }: { ruleCount: number }) {
  const href =
    ruleCount > 0 ? "/conversions" : "/conversions?nova=automation_kinbox";
  return (
    <div className="integration-modal-stack">
      <div className="integration-modal-note">
        <strong>
          {ruleCount > 0
            ? `${ruleCount} ${ruleCount === 1 ? "regra configurada" : "regras configuradas"}`
            : "Como funciona"}
        </strong>
        <p className="muted">
          O Kinbox não tem conexão própria. Ele funciona por regra em
          Conversões: uma regra por evento, e a automação do Kinbox chama a URL
          da regra para o contato que veio do anúncio virar conversão. Crie a
          regra, copie a URL e use o script abaixo numa ação de código da
          automação (o script de cada regra aparece em Gerenciar).
        </p>
        <KinboxScriptGuide eventName="Purchase" forRule={false} />
        <Link className="button primary" href={href}>
          {ruleCount > 0
            ? "Gerenciar regras do Kinbox"
            : "Configurar regra do Kinbox"}
        </Link>
      </div>
    </div>
  );
}
