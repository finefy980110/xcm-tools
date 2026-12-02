import type { Asset, SdkCtx } from '@galacticcouncil/sdk-next';
import { createSdkContext } from '@galacticcouncil/sdk-next';
import type { AssetClient } from '@galacticcouncil/sdk-next/client';
import type { Trade, TradeRouter } from '@galacticcouncil/sdk-next/sor';
import type { TxBuilderFactory } from '@galacticcouncil/sdk-next/tx';
import type { TAssetInfo } from '@paraspell/sdk-core';
import {
  AmountTooLowError,
  findNativeAssetInfoOrThrow,
  getAssets,
  getNativeAssetSymbol,
  InvalidCurrencyError,
  UnableToComputeError,
} from '@paraspell/sdk-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TPapiGetAmountOutOptions, TPapiSwapOptions } from '../../types';
import HydrationExchange from './HydrationExchange';
import * as utils from './utils';

vi.mock('@galacticcouncil/sdk-next', () => ({
  createSdkContext: vi.fn(),
}));

vi.mock('@paraspell/sdk-core', { spy: true });

vi.mock('./utils');

describe('HydrationExchange', () => {
  const apiPapi = {} as TPapiSwapOptions<unknown, unknown, unknown>['apiPapi'];
  let chain: HydrationExchange;
  let mockTxBuilderFactory: TxBuilderFactory;
  let mockTradeRouter: TradeRouter;
  let mockAssetClient: AssetClient;
  let mockDestroy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    chain = new HydrationExchange('Hydration');

    const mockGet = vi.fn().mockReturnValue('mockExtrinsic');
    const mockBuild = vi.fn().mockResolvedValue({ get: mockGet });
    const mockWithBeneficiary = vi.fn().mockReturnValue({ build: mockBuild });
    const mockWithSlippage = vi.fn().mockReturnValue({ withBeneficiary: mockWithBeneficiary });
    const mockTrade = vi.fn().mockReturnValue({ withSlippage: mockWithSlippage });

    mockTxBuilderFactory = {
      trade: mockTrade,
    } as unknown as TxBuilderFactory;

    mockTradeRouter = {
      getBestSell: vi.fn(),
      getPools: vi.fn(),
      getSpotPrice: vi.fn(),
    } as unknown as TradeRouter;

    mockAssetClient = {
      getSupported: vi.fn(),
    } as unknown as AssetClient;

    mockDestroy = vi.fn();

    vi.mocked(createSdkContext).mockResolvedValue({
      api: { router: mockTradeRouter },
      client: { asset: mockAssetClient },
      tx: mockTxBuilderFactory,
      destroy: mockDestroy,
    } as unknown as SdkCtx);

    vi.mocked(getNativeAssetSymbol).mockReturnValue('HDX');
    vi.mocked(findNativeAssetInfoOrThrow).mockReturnValue({
      symbol: 'HDX',
      decimals: 12,
    } as TAssetInfo);
  });

  describe('swapCurrency', () => {
    it('throws UnableToComputeError if priceInfo is not found (and currencyTo is not native)', async () => {
      vi.spyOn(utils, 'getAssetInfo')
        .mockResolvedValueOnce({ decimals: 12, id: 1, symbol: 'ABC' } as Asset)
        .mockResolvedValueOnce({ decimals: 12, id: 2, symbol: 'XYZ' } as Asset)
        .mockResolvedValueOnce({ decimals: 12, id: 999, symbol: 'HDX' } as Asset);

      const mockTrade = {
        amountOut: 10000000000000000n,
      } as unknown as Trade;

      vi.spyOn(mockTradeRouter, 'getBestSell').mockResolvedValue(mockTrade);
      const spotPriceSpy = vi
        .spyOn(mockTradeRouter, 'getSpotPrice')
        .mockImplementation((assetIdA: number, assetIdB: number) => {
          if (assetIdA === 2 && assetIdB === 999) {
            return Promise.resolve(undefined);
          }
          return Promise.resolve({ amount: 1000000000000n, decimals: 12 });
        });

      const options = {
        origin: { chain: 'Acala' },
        assetFrom: { symbol: 'ABC' },
        assetTo: { symbol: 'XYZ' },
        slippagePct: '1',
        amount: 10000n,
        apiPapi,
      } as TPapiSwapOptions<unknown, unknown, unknown>;
      const toDestTransactionFee = 10n;

      await expect(chain.swapCurrency(options, toDestTransactionFee)).rejects.toThrow(
        UnableToComputeError,
      );

      expect(spotPriceSpy).toHaveBeenCalledWith(2, 999);
    });

    it('throws if currencyFrom does not exist', async () => {
      vi.spyOn(utils, 'getAssetInfo').mockResolvedValueOnce(undefined);
      vi.spyOn(utils, 'getAssetInfo').mockResolvedValueOnce({ decimals: 12, id: 2 } as Asset);

      const options = {
        assetFrom: { symbol: 'NON_EXISTENT' },
        assetTo: { symbol: 'XYZ' },
        slippagePct: '1',
        amount: 100n,
        apiPapi,
      } as TPapiSwapOptions<unknown, unknown, unknown>;
      const toDestTransactionFee = 10n;

      await expect(chain.swapCurrency(options, toDestTransactionFee)).rejects.toThrow(
        InvalidCurrencyError,
      );
      expect(mockDestroy).toHaveBeenCalledTimes(1);
    });

    it('throws if currencyTo does not exist', async () => {
      vi.spyOn(utils, 'getAssetInfo').mockResolvedValueOnce({ decimals: 12, id: 1 } as Asset);
      vi.spyOn(utils, 'getAssetInfo').mockResolvedValueOnce(undefined);

      const options = {
        assetFrom: { symbol: 'ABC' },
        assetTo: { symbol: 'NON_EXISTENT' },
        slippagePct: '1',
        amount: 100n,
        apiPapi,
      } as TPapiSwapOptions<unknown, unknown, unknown>;

      const toDestTransactionFee = 10n;

      await expect(chain.swapCurrency(options, toDestTransactionFee)).rejects.toThrow(
        InvalidCurrencyError,
      );
    });

    it('returns a fixed price when swapping to the native currency', async () => {
      vi.spyOn(utils, 'getAssetInfo')
        .mockResolvedValueOnce({ decimals: 12, id: 1, symbol: 'ABC' } as Asset)
        .mockResolvedValueOnce({ decimals: 12, id: 999, symbol: 'HDX' } as Asset)
        .mockResolvedValueOnce({ decimals: 12, id: 999, symbol: 'HDX' } as Asset);

      vi.spyOn(mockTradeRouter, 'getBestSell').mockResolvedValue({
        amountOut: 10000000000000000n,
      } as unknown as Trade);
      vi.spyOn(mockTradeRouter, 'getSpotPrice').mockResolvedValue({
        amount: 1000000000000n,
        decimals: 12,
      });

      const options = {
        origin: {
          chain: 'Acala',
        },
        assetFrom: { symbol: 'ABC' },
        assetTo: { symbol: 'HDX' },
        slippagePct: '1',
        amount: 10000n,
        apiPapi,
      } as TPapiSwapOptions<unknown, unknown, unknown>;
      const toDestTransactionFee = 10n;

      const result = await chain.swapCurrency(options, toDestTransactionFee);

      expect(result.tx).toBe('mockExtrinsic');
      expect(result.amountOut).toBe(9999999999999989n);
    });

    it('throws if the amountWithoutFee becomes zero or negative', async () => {
      vi.spyOn(utils, 'getAssetInfo').mockResolvedValueOnce({ decimals: 12, id: 1 } as Asset);
      vi.spyOn(utils, 'getAssetInfo').mockResolvedValueOnce({ decimals: 12, id: 2 } as Asset);

      const options = {
        origin: {
          chain: 'Acala',
        },
        assetFrom: { symbol: 'ABC' },
        assetTo: { symbol: 'XYZ' },
        slippagePct: '1',
        amount: 1n,
        apiPapi,
      } as TPapiSwapOptions<unknown, unknown, unknown>;

      const toDestTransactionFee = 10n;

      await expect(chain.swapCurrency(options, toDestTransactionFee)).rejects.toThrow(
        AmountTooLowError,
      );
    });

    it('calls tradeRouter.getBestSell with correct arguments and returns correct tx / amountOut', async () => {
      vi.spyOn(utils, 'getAssetInfo')
        .mockResolvedValueOnce({ decimals: 12, id: 1, symbol: 'ABC' } as Asset)
        .mockResolvedValueOnce({ decimals: 12, id: 2, symbol: 'XYZ' } as Asset)
        .mockResolvedValueOnce({ decimals: 12, id: 999, symbol: 'HDX' } as Asset);

      const mockTrade = {
        amountOut: 10000000000000000n,
      } as unknown as Trade;

      vi.spyOn(mockTradeRouter, 'getBestSell').mockResolvedValue(mockTrade);
      vi.spyOn(mockTradeRouter, 'getSpotPrice').mockResolvedValue({
        amount: 1000000000000n,
        decimals: 12,
      });

      const options = {
        assetFrom: { symbol: 'ABC' },
        assetTo: { symbol: 'XYZ' },
        slippagePct: '1',
        amount: 10000n,
        apiPapi,
      } as TPapiSwapOptions<unknown, unknown, unknown>;
      const toDestTransactionFee = 10n;

      const tradeSpy = vi.spyOn(mockTxBuilderFactory, 'trade');
      const slippageSpy = vi.spyOn(mockTxBuilderFactory.trade(mockTrade), 'withSlippage');

      const result = await chain.swapCurrency(options, toDestTransactionFee);

      expect(result.tx).toBe('mockExtrinsic');
      expect(typeof result.amountOut).toBe('bigint');

      expect(tradeSpy).toHaveBeenCalledWith(mockTrade);
      expect(slippageSpy).toHaveBeenCalledWith(1);
      expect(mockDestroy).toHaveBeenCalledTimes(1);
    });

    it('throws AmountTooLowError if final amountOut is negative after fees', async () => {
      vi.spyOn(utils, 'getAssetInfo')
        .mockResolvedValueOnce({ decimals: 12, id: 1, symbol: 'ABC' } as Asset)
        .mockResolvedValueOnce({ decimals: 12, id: 2, symbol: 'XYZ' } as Asset)
        .mockResolvedValueOnce({ decimals: 12, id: 999, symbol: 'HDX' } as Asset);

      const mockTrade = {
        amountOut: 5n,
      } as unknown as Trade;

      vi.spyOn(mockTradeRouter, 'getBestSell').mockResolvedValue(mockTrade);
      vi.spyOn(mockTradeRouter, 'getSpotPrice').mockResolvedValue({
        amount: 1000000000000n,
        decimals: 12,
      });

      const options = {
        assetFrom: { symbol: 'ABC' },
        assetTo: { symbol: 'XYZ' },
        slippagePct: '1',
        amount: 100n,
        apiPapi,
      } as TPapiSwapOptions<unknown, unknown, unknown>;

      const toDestTransactionFee = 99999n;

      await expect(chain.swapCurrency(options, toDestTransactionFee)).rejects.toThrow(
        AmountTooLowError,
      );
    });
  });

  describe('getDexConfig', () => {
    it('returns dex config', async () => {
      const mockAssets = [
        { symbol: 'ABC', id: 1 },
        { symbol: 'XYZ', id: 2 },
        { symbol: 'UNPOOLED', id: 3 },
      ] as Asset[];

      vi.spyOn(mockAssetClient, 'getSupported').mockResolvedValue(mockAssets);
      vi.spyOn(mockTradeRouter, 'getPools').mockResolvedValue([
        { tokens: [{ id: 1 }, { id: 2 }] },
      ] as never);

      vi.mocked(getAssets).mockReturnValue([
        {
          symbol: 'ABC',
          decimals: 12,
          existentialDeposit: '1000',
          assetId: '1',
          location: { parents: 0, interior: 'Here' },
        },
        {
          symbol: 'XYZ',
          decimals: 12,
          existentialDeposit: '1000',
          assetId: '2',
          location: { parents: 1, interior: 'Here' },
        },
        {
          symbol: 'UNPOOLED',
          decimals: 12,
          existentialDeposit: '1000',
          assetId: '3',
          location: { parents: 1, interior: { X1: [{ Parachain: 1000 }] } },
        },
      ]);

      const result = await chain.getDexConfig(apiPapi);

      expect(result).toEqual({
        isOmni: true,
        assets: [
          {
            parents: 0,
            interior: 'Here',
          },
          {
            parents: 1,
            interior: 'Here',
          },
        ],
        pairs: [],
      });
    });
  });

  describe('getAmountOut', () => {
    it('returns the correct amountOut', async () => {
      vi.spyOn(mockTradeRouter, 'getBestSell').mockResolvedValue({
        amountOut: 100n,
      } as unknown as Trade);

      vi.spyOn(utils, 'getAssetInfo').mockResolvedValueOnce({ decimals: 12, id: 1 } as Asset);
      vi.spyOn(utils, 'getAssetInfo').mockResolvedValueOnce({ decimals: 12, id: 2 } as Asset);

      const options = {
        assetFrom: { symbol: 'DOT' },
        assetTo: { symbol: 'HDX' },
        amount: 100n,
        origin: {},
        apiPapi,
      } as TPapiGetAmountOutOptions<unknown, unknown, unknown>;

      const amountOut = await chain.getAmountOut(options);

      expect(amountOut).toBe(100n);
      expect(mockDestroy).toHaveBeenCalledTimes(1);
    });

    it('destroys the sdk context when the asset lookup fails', async () => {
      vi.spyOn(utils, 'getAssetInfo').mockResolvedValue(undefined);

      const options = {
        assetFrom: { symbol: 'DOT' },
        assetTo: { symbol: 'HDX' },
        amount: 100n,
        origin: {},
        apiPapi,
      } as TPapiGetAmountOutOptions<unknown, unknown, unknown>;

      await expect(chain.getAmountOut(options)).rejects.toThrow(InvalidCurrencyError);
      expect(mockDestroy).toHaveBeenCalledTimes(1);
    });
  });

  describe('quote vs execution input consistency', () => {
    it('passes the same 99% fee-buffered input in getAmountOut and swapCurrency when origin is set', async () => {
      vi.spyOn(utils, 'getAssetInfo').mockImplementation((_client, asset) => {
        if ('symbol' in asset && asset.symbol === 'ABC') {
          return Promise.resolve({ decimals: 12, id: 1, symbol: 'ABC' } as Asset);
        }
        if ('symbol' in asset && asset.symbol === 'HDX') {
          return Promise.resolve({ decimals: 12, id: 999, symbol: 'HDX' } as Asset);
        }
        return Promise.resolve({ decimals: 12, id: 2, symbol: 'XYZ' } as Asset);
      });

      // Even if calculateFee would return a fee != 1% (e.g. 5%), swapCurrency uses DEST_FEE_BUFFER_PCT (-1%)
      vi.mocked(utils.calculateFee).mockResolvedValue(50_000_000_000_000n);
      vi.spyOn(mockTradeRouter, 'getSpotPrice').mockResolvedValue({
        amount: 1_000_000_000_000n,
        decimals: 12,
      });

      const getBestSellSpy = vi
        .spyOn(mockTradeRouter, 'getBestSell')
        .mockImplementation((_assetIn, _assetOut, amountIn) => {
          const scaledOut = BigInt(Math.round(Number(amountIn) * 1e12)) * 2n;
          return Promise.resolve({ amountOut: scaledOut } as unknown as Trade);
        });

      const amount = 1_000_000_000_000_000n; // 1000 ABC (12 decimals)
      const origin = { chain: 'Acala' } as TPapiSwapOptions<unknown, unknown, unknown>['origin'];

      const quotedAmountOut = await chain.getAmountOut({
        assetFrom: { symbol: 'ABC' },
        assetTo: { symbol: 'XYZ' },
        amount,
        origin,
        slippagePct: '0',
        apiPapi,
      } as TPapiGetAmountOutOptions<unknown, unknown, unknown>);

      const swapResult = await chain.swapCurrency(
        {
          assetFrom: { symbol: 'ABC' },
          assetTo: { symbol: 'XYZ' },
          amount,
          origin,
          slippagePct: '0',
          sender: 'sender',
          recipient: 'sender',
          feeCalcAddress: 'sender',
          apiPapi,
        } as TPapiSwapOptions<unknown, unknown, unknown>,
        0n,
      );

      expect(getBestSellSpy).toHaveBeenNthCalledWith(1, 1, 2, '990');
      expect(getBestSellSpy).toHaveBeenNthCalledWith(2, 1, 2, '990');
      expect(swapResult.amountOut).toBe(quotedAmountOut);
      expect(utils.calculateFee).not.toHaveBeenCalled();
    });

    it('passes the full 100% input in both getAmountOut and swapCurrency when origin is undefined', async () => {
      vi.spyOn(utils, 'getAssetInfo').mockImplementation((_client, asset) => {
        if ('symbol' in asset && asset.symbol === 'ABC') {
          return Promise.resolve({ decimals: 12, id: 1, symbol: 'ABC' } as Asset);
        }
        if ('symbol' in asset && asset.symbol === 'HDX') {
          return Promise.resolve({ decimals: 12, id: 999, symbol: 'HDX' } as Asset);
        }
        return Promise.resolve({ decimals: 12, id: 2, symbol: 'XYZ' } as Asset);
      });

      vi.spyOn(mockTradeRouter, 'getSpotPrice').mockResolvedValue({
        amount: 1_000_000_000_000n,
        decimals: 12,
      });

      const getBestSellSpy = vi
        .spyOn(mockTradeRouter, 'getBestSell')
        .mockImplementation((_assetIn, _assetOut, amountIn) => {
          const scaledOut = BigInt(Math.round(Number(amountIn) * 1e12)) * 2n;
          return Promise.resolve({ amountOut: scaledOut } as unknown as Trade);
        });

      const amount = 1_000_000_000_000_000n; // 1000 ABC

      const quotedAmountOut = await chain.getAmountOut({
        assetFrom: { symbol: 'ABC' },
        assetTo: { symbol: 'XYZ' },
        amount,
        slippagePct: '0',
        apiPapi,
      } as TPapiGetAmountOutOptions<unknown, unknown, unknown>);

      const swapResult = await chain.swapCurrency(
        {
          assetFrom: { symbol: 'ABC' },
          assetTo: { symbol: 'XYZ' },
          amount,
          slippagePct: '0',
          sender: 'sender',
          recipient: 'sender',
          feeCalcAddress: 'sender',
          apiPapi,
        } as TPapiSwapOptions<unknown, unknown, unknown>,
        0n,
      );

      expect(getBestSellSpy).toHaveBeenNthCalledWith(1, 1, 2, '1000');
      expect(getBestSellSpy).toHaveBeenNthCalledWith(2, 1, 2, '1000');
      expect(swapResult.amountOut).toBe(quotedAmountOut);
    });
  });
});
