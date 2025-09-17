"use client";
import React, { createContext, useContext, useState } from "react";

type TabsCtx = { value: string; setValue: (v: string) => void };
const TabsCtx = createContext<TabsCtx | null>(null);

export function Tabs({ defaultValue, children }: { defaultValue: string; children: React.ReactNode }) {
  const [value, setValue] = useState(defaultValue);
  return <TabsCtx.Provider value={{ value, setValue }}>{children}</TabsCtx.Provider>;
}

export function TabsList(props: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`inline-flex gap-2 border rounded-lg p-1 ${props.className || ""}`} />;
}

type TriggerProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  value: string;
  children: React.ReactNode;
};

export function TabsTrigger({ value, children, className = "", onClick, ...rest }: TriggerProps) {
  const ctx = useContext(TabsCtx)!;
  const active = ctx.value === value;
  return (
    <button
      type="button"
      onClick={(e) => {
        ctx.setValue(value);
        onClick?.(e);
      }}
      className={`px-3 h-8 rounded-md text-sm ${active ? "bg-black text-white" : "bg-transparent"} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function TabsContent({ value, children, className = "" }: { value: string; children: React.ReactNode; className?: string }) {
  const ctx = useContext(TabsCtx)!;
  if (ctx.value !== value) return null;
  return <div className={className}>{children}</div>;
}
