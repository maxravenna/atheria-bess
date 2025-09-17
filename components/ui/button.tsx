import React from "react";

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "default" | "secondary" | "outline";
};

export function Button({ variant = "default", className = "", ...props }: Props) {
  const base = "h-9 px-4 rounded-xl text-sm transition-colors";
  const style =
    variant === "secondary"
      ? "bg-gray-100 hover:bg-gray-200"
      : variant === "outline"
      ? "border hover:bg-gray-50"
      : "bg-brand text-white hover:bg-brand/90"; // <-- usa il colore brand

  return <button {...props} className={`${base} ${style} ${className}`} />;
}
