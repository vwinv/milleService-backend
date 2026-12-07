import { Type } from "class-transformer";
import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  MinLength,
} from "class-validator";

export class InitFactureStripeDto {
  @IsString()
  @MinLength(3)
  factureId!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  amountFcfa!: number;

  @IsOptional()
  @IsString()
  label?: string;

  /** card = CB Stripe · bank_transfer = virement SEPA */
  @IsOptional()
  @IsString()
  @IsIn(["card", "bank_transfer"])
  method?: "card" | "bank_transfer";

  /** Doit contenir le placeholder littéral {CHECKOUT_SESSION_ID}. */
  @IsString()
  @MinLength(8)
  successUrl!: string;

  @IsString()
  @MinLength(8)
  cancelUrl!: string;
}
