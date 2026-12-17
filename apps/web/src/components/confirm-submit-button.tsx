"use client";

import { useFormStatus } from "react-dom";

/** Botão de envio que pede confirmação (window.confirm) antes. */
export function ConfirmSubmitButton({
  confirmMessage,
  label,
  pendingLabel = "Salvando...",
  className = "button compact-button",
}: {
  confirmMessage: string;
  label: string;
  pendingLabel?: string;
  className?: string;
}) {
  const { pending } = useFormStatus();

  return (
    <button
      className={className}
      disabled={pending}
      onClick={(event) => {
        if (!window.confirm(confirmMessage)) event.preventDefault();
      }}
      type="submit"
    >
      {pending ? pendingLabel : label}
    </button>
  );
}
