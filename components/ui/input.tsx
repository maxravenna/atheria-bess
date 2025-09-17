import React from "react";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className = "", ...props }, ref) => (
    <input
      ref={ref}
      {...props}
      className={[
        "h-9 w-full rounded-md px-3",
        "bg-white",                            // fondo bianco
        "border border-brand",                 // bordo brand
        "text-brand placeholder:text-brand/60", // testo + placeholder brand
        "focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand",
        className,
      ].join(" ")}
    />
  )
);
Input.displayName = "Input";
