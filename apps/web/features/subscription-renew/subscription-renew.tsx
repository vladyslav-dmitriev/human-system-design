"use client";

import { apiFetch } from "@/shared/lib/api-client";
import React, { useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AutoRenewToggle } from "./auto-renew-toggle";
import { useTranslations } from "next-intl";
import { API_URL } from "@/api";
import { useApiErrorMessage } from "@/shared/hooks/use-api-error-message";
import { getApiError } from "@/shared/lib/api-error";

interface SubscriptionRenewBlockProps {
  // Stripe subscription status: active, past_due, canceled, trialing, ...
  status: string | null | undefined;
  autoRenew: boolean;
  onSuccessChange(autoRenew: boolean): void;
}

export function SubscriptionRenew({
  status,
  autoRenew,
  onSuccessChange,
}: SubscriptionRenewBlockProps) {
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const isPremium = status === "active" || status === "past_due";

  const t = useTranslations();
  const apiErrorMessage = useApiErrorMessage();

  if (!isPremium) return null;

  const handleToggleRenew = async () => {
    setIsLoading(true);

    try {
      const response = await apiFetch(API_URL.billing.subscriptionsRenew(), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoRenew: !autoRenew }),
      });

      if (!response.ok) {
        const apiError = await getApiError(response);
        toast.error(t("auto_renew_failed"), {
          description: apiErrorMessage(apiError),
        });
        return;
      }

      const data = await response.json();

      onSuccessChange(data.autoRenew);

      toast.success(
        autoRenew
          ? t("auto_renew_message_turned_off")
          : t("auto_renew_message_restored"),
      );
    } catch (error) {
      console.error(error);
      toast.error(t("auto_renew_failed"));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Card className="border border-muted/50 shadow-[0_8px_30px_rgb(0,0,0,0.04)] bg-background/60 backdrop-blur-md rounded-xl overflow-hidden transition-all duration-300">
      <CardHeader className="space-y-1.5 pb-5">
        <CardTitle className="text-md font-semibold tracking-tight text-foreground/90 flex items-center gap-2">
          <div className="p-1.5 bg-secondary/50 rounded-md border border-muted/40">
            <RefreshCw className="h-3.5 w-3.5 text-muted-foreground/80 stroke-[1.5]" />
          </div>
          {t("auto_renew_title")}
        </CardTitle>
        <CardDescription className="text-sm text-muted-foreground/80 leading-relaxed max-w-[80%] pl-1">
          {t("auto_renew_description")}
        </CardDescription>
      </CardHeader>

      <CardContent className="pb-6">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 p-3 bg-secondary/10 border border-muted/30 rounded-lg">
          {/* Кнопка переключения справа */}
          <AutoRenewToggle
            autoRenew={autoRenew}
            isLoading={isLoading}
            handleToggleRenew={handleToggleRenew}
          />
        </div>
      </CardContent>
    </Card>
  );
}
