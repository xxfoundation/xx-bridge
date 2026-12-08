import {
  Typography,
  Stack,
  Divider,
  TextField,
  useMediaQuery,
  Tooltip,
  CircularProgress,
  Link
} from '@mui/material'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  useAccount,
  useBalance,
  useBlockNumber,
  useReadContract,
  useEstimateFeesPerGas
} from 'wagmi'
import { zeroAddress } from 'viem'
import { BN, BN_ZERO } from '@polkadot/util'
import useApi from '@/plugins/substrate/hooks/useApi'
import useAccounts from '@/plugins/substrate/hooks/useAccounts'
import contracts from '@/contracts'
import {
  formatBalance,
  formatValueToSuffix,
  isETHAddress,
  parseBalance,
  shortenHash,
  usdSuffix
} from '@/utils'
import {
  BRIDGE_ADDRESS,
  BRIDGE_ERC20_HANDLER_ADDRESS,
  BRIDGE_ID_ETH_MAINNET,
  BRIDGE_ID_XXNETWORK,
  BRIDGE_RELAYER_FEE_ADDRESS,
  GAS_ESTIMATE_RELAYER_FEE,
  WRAPPED_XX_ADDRESS,
  RELAYER_FEE_WARNING,
  ethereumMainnet,
  xxNetwork
} from '@/consts'
import CurrencyInputField from '../custom/CurrencyInputField'
import StyledButton from '../custom/StyledButton'
import theme from '@/theme'
import Balance from '../custom/Balance'
import ModalWrapper from '../Modals/ModalWrapper'
import Loading from '../Utils/Loading'
import useXxBalance from '@/hooks/useXxBalance'
import Status from './ProgressBar/Status'
import { useAppSelector, useAppDispatch } from '@/plugins/redux/hooks'
import { getTxFromAddress } from '@/plugins/redux/selectors'
import { RootState } from '@/plugins/redux/types'
import { actions } from '@/plugins/redux/reducers'
import { State } from './ProgressBar/XXToETH'

// The fee check runs on values read from Ethereum. Older than this, they are
// not trusted for starting a transfer (they refresh every block, about 12 s).
const ETH_READS_MAX_AGE_MS = 90 * 1000

// Minting to the zero address reverts, which leaves the XX locked. Minting to
// one of the bridge's own contracts leaves the wXX in that contract.
const BRIDGE_CONTRACTS = [
  WRAPPED_XX_ADDRESS,
  BRIDGE_ERC20_HANDLER_ADDRESS,
  BRIDGE_ADDRESS,
  BRIDGE_RELAYER_FEE_ADDRESS
].map(contract => contract.toLowerCase())

// Why the wXX can't be minted to this address, or undefined when it can
const recipientProblem = (address: string): string | undefined => {
  if (!isETHAddress(address) || address.toLowerCase() === zeroAddress) {
    return 'Invalid address'
  }
  if (BRIDGE_CONTRACTS.includes(address.toLowerCase())) {
    return 'This is a bridge contract. Enter your own ETH address.'
  }
  return undefined
}

// Why this amount of XX can't be sent, or undefined when it can. max is the
// balance minus the xx fee.
// TODO: Parsing from BN to number can overflow if the value is bigger than Number.MAX_SAFE_INTEGER (9007199254740991) ~ 9e15 ~ 9M xx
const amountProblem = (value: number, max: number): string | undefined => {
  if (value > max) {
    return 'Exceeds balance'
  }
  if (value < 1) {
    return 'Minimum amount is 1'
  }
  if (value > 9000000) {
    return 'Maximum amount is 9,000,000 (9 Million) xx'
  }
  return undefined
}

interface XXToETHProps {
  ethPrice?: string
  xxPrice?: string
}

const XXToETH: React.FC<XXToETHProps> = ({ ethPrice, xxPrice }) => {
  // Hooks
  const { address } = useAccount()
  const { selectedAccount, connectWallet, hasExtensions } = useAccounts()
  const { xxBalance } = useXxBalance(selectedAccount?.address || '')
  const { api, ready } = useApi()

  // State
  const [noxx, setNoxx] = useState<boolean>(false)
  const [input, setInput] = useState<number | null>(null)
  const [transferValue, setTransferValue] = useState<bigint>(BigInt(0))
  const [valueError, setError] = useState<string | undefined>()
  const [recipient, setRecipient] = useState<string>('')
  const [recipientError, setRecipientError] = useState<string | undefined>()
  const [ethBalance, setEthBalance] = useState<number>(0)
  const [wrappedXXBalance, setWrappedXXBalance] = useState<number>()
  const [allowTransfer, setAllowTransfer] = useState<boolean>(false)
  const [gasPrice, setGasPrice] = useState<number>()
  const [fees, setFees] = useState<string>('0')
  const [feesError, setFeesError] = useState<string | undefined>()
  const [xxFeeValue, setXXFeeValue] = useState<BN>(BN_ZERO)
  const [xxFee, setXXFee] = useState<string>('0')
  const [xxFeeError, setXXFeeError] = useState<string | undefined>()
  const [retrying, setRetrying] = useState<boolean>(false)
  const [warning, setWarning] = useState<boolean>(false)

  // Max xx that can be transferred, in planck and as the field's number
  const maxXXPlanck = useMemo(() => {
    const max = xxBalance.sub(xxFeeValue)
    return max.isNeg() ? BigInt(0) : BigInt(max.toString())
  }, [xxBalance, xxFeeValue])
  const maxXXValue = useMemo(
    () => parseFloat(maxXXPlanck.toString()) / 1e9,
    [maxXXPlanck]
  )

  // Check screen checkpoints
  const isMobile = useMediaQuery(theme.breakpoints.down('tablet'))

  // use redux
  const tx = useAppSelector(
    (state: RootState) =>
      selectedAccount?.address &&
      getTxFromAddress(state, selectedAccount.address)
  )
  // const fromNative = useAppSelector(
  //   (state: RootState) => address && getFromNativeFromAddress(state, address)
  // )
  const dispatch = useAppDispatch()

  // check if transfer is in progress
  const startTransfer = useMemo(() => !!(tx && tx.status.step > 0), [tx])

  // Can't send xx -> eth when no xx account is available
  useEffect(() => {
    if (!selectedAccount) {
      setNoxx(true)
    } else {
      setNoxx(false)
    }
  }, [startTransfer, selectedAccount])

  // Value computation
  const setValue = useCallback(
    (value: number | null) => {
      const problem =
        value === null ? undefined : amountProblem(value, maxXXValue)
      setError(problem)
      if (!problem) {
        if (value === maxXXValue) {
          // Max. Converting the number back can land a planck above the max,
          // and the chain then refuses the transfer.
          setTransferValue(maxXXPlanck)
        } else if (value) {
          setTransferValue(
            BigInt(Math.round(value * 10 ** xxNetwork.gasToken.decimals))
          )
        } else {
          setTransferValue(BigInt(0))
        }
      }
      setInput(value)
    },
    [maxXXValue, maxXXPlanck]
  )

  // The max moves with the balance and the xx fee, so an amount entered
  // earlier is checked again
  useEffect(() => {
    if (!startTransfer && input !== null) {
      setValue(input)
    }
  }, [setValue])

  // That check lands one render after the max changes. The Transfer button
  // checks the amount itself, so it is never enabled in between.
  const validAmount = input !== null && !amountProblem(input, maxXXValue)

  // Validate recipient
  const validateRecipient = useCallback((value: string) => {
    setRecipientError(recipientProblem(value))
    setRecipient(value)
  }, [])

  // Network fees
  const {
    data: feeData,
    dataUpdatedAt: feeUpdatedAt,
    isError: feeError,
    isLoading: feeLoading,
    refetch: refetchFees
  } = useEstimateFeesPerGas()

  // Get current relayer fee from contract
  const {
    data: relayerFee,
    dataUpdatedAt: relayerFeeUpdatedAt,
    isError: relayerFeeError,
    isLoading: relayerFeeLoading,
    refetch: refetchRelayerFee
  } = useReadContract({
    address: BRIDGE_RELAYER_FEE_ADDRESS,
    abi: contracts.relayerFeeAbi,
    functionName: 'currentFee'
  })

  /* -------------------------------------------------------------------------- */
  /*                            Get account balances                            */
  /* -------------------------------------------------------------------------- */

  // ETH
  const {
    data: ethData,
    dataUpdatedAt: ethUpdatedAt,
    isError: ethError,
    isLoading: ethLoading,
    refetch: refetchBalance
  } = useBalance({ address })

  // Recipient's wrapped xx, read only once the recipient is a valid address
  const validRecipient = !recipientProblem(recipient)
  const {
    data: wrappedXXData,
    isError: wrappedXXError,
    refetch: refetchWrappedXX
  } = useReadContract({
    address: WRAPPED_XX_ADDRESS,
    abi: contracts.ierc20Abi,
    functionName: 'balanceOf',
    args: [recipient as `0x${string}`],
    query: { enabled: validRecipient }
  })

  // Set values and errors
  useEffect(() => {
    // Gas fee
    if (feeData) {
      // Add 10% for faster txs
      if (feeData.gasPrice) {
        setGasPrice(Number(feeData.gasPrice) * 1.1)
      } else if (feeData.maxFeePerGas) {
        setGasPrice(Number(feeData.maxFeePerGas) * 1.1)
      } else {
        console.error('Error fetching gas price', feeData)
        setGasPrice(undefined)
      }
    }
    // ETH Balance
    if (ethData) {
      setEthBalance(parseBalance(ethData.value, ethData.decimals))
    } else if (ethError) {
      console.error('Error fetching ETH balance', ethError)
      setEthBalance(0)
    }
    // The recipient's wrapped XX balance is only shown, never checked, so
    // it doesn't hold up the form: a dash until a valid recipient's read lands
    if (validRecipient && wrappedXXData !== undefined) {
      setWrappedXXBalance(
        parseBalance(wrappedXXData, ethereumMainnet.token.decimals)
      )
    } else {
      if (validRecipient && wrappedXXError) {
        console.error('Error fetching wrapped XX balance', wrappedXXError)
      }
      setWrappedXXBalance(undefined)
    }
  }, [
    feeData,
    ethData,
    ethError,
    wrappedXXData,
    wrappedXXError,
    validRecipient
  ])

  // Refetch values every block
  // No need to refetch allowance
  const { data: blockNumber } = useBlockNumber({ watch: true })
  useEffect(() => {
    refetchFees()
    refetchRelayerFee()
    refetchBalance()
    // refetch() runs even when the query is disabled
    if (validRecipient) refetchWrappedXX()
  }, [
    blockNumber,
    refetchFees,
    refetchRelayerFee,
    refetchBalance,
    refetchWrappedXX,
    validRecipient
  ])

  // Set fees
  useEffect(() => {
    if (api && ready && gasPrice && selectedAccount && relayerFee) {
      // Gas fee + relayer fee
      const fee =
        BigInt((GAS_ESTIMATE_RELAYER_FEE * gasPrice).toFixed(0)) + relayerFee
      const feeValue = formatBalance(fee, 18, 6)
      setFees(feeValue)
      // Set warning if relayer fee is over the limit
      if (relayerFee > RELAYER_FEE_WARNING) {
        setWarning(true)
      } else {
        setWarning(false)
      }
      // Set fee error if balance is insufficient
      if (Number(feeValue) > ethBalance) {
        setFeesError('Insufficient ETH balance')
      } else {
        setFeesError(undefined)
      }
    } else {
      setFees('0')
    }
  }, [api, ready, gasPrice, selectedAccount, relayerFee, ethBalance])

  // Tx fee for xx swap.transferNative call. The max amount and the Transfer
  // button wait for it, so it doesn't wait for the Ethereum reads. Like
  // them, it is estimated again every block.
  useEffect(() => {
    if (api && ready && selectedAccount) {
      const extrinsic = api.tx.swap.transferNative(
        BigInt(1 * 10 ** xxNetwork.gasToken.decimals),
        zeroAddress,
        BRIDGE_ID_ETH_MAINNET
      )
      extrinsic
        .paymentInfo(selectedAccount.address)
        .then(({ partialFee }) => {
          setXXFeeValue(partialFee)
          const feeStr = formatBalance(
            partialFee.toString(),
            xxNetwork.gasToken.decimals,
            6
          )
          setXXFee(feeStr)
          setXXFeeError(undefined)
        })
        .catch(err => {
          console.error('Error estimating the XX fee', err)
          setXXFeeError('Could not estimate the XX fee')
        })
    } else {
      setXXFeeValue(BN_ZERO)
      setXXFee('0')
      setXXFeeError(undefined)
    }
  }, [api, ready, selectedAccount, blockNumber])

  // Compared at render time with the latest balance: an estimate started
  // before the balance arrived can land after it
  const xxFeeProblem =
    xxFeeError ||
    (xxFeeValue.gt(xxBalance) ? 'Insufficient XX balance' : undefined)
  const estimatingXXFee =
    !!(api && ready && selectedAccount) && xxFeeValue.isZero() && !xxFeeError

  // Update loading state
  const loadingState = useMemo(() => {
    switch (true) {
      case ethLoading:
        return 'Fetching ETH balance...'
      case feeLoading:
        return 'Fetching network fees...'
      case relayerFeeLoading:
        return 'Fetching relayer fee...'
      default:
        return ''
    }
  }, [ethLoading, feeLoading, relayerFeeLoading])

  // Update error state
  // A failed refresh keeps the last value it read; only a read that never
  // succeeded blocks the form.
  const errorState = useMemo(() => {
    switch (true) {
      case ethError && ethData === undefined:
        return 'Error fetching ETH balance'
      case feeError && feeData === undefined:
        return 'Error fetching network fees'
      case relayerFeeError && relayerFee === undefined:
        return 'Error fetching relayer fee'
      default:
        return ''
    }
  }, [ethError, ethData, feeError, feeData, relayerFeeError, relayerFee])

  // Retry the reads behind the error box. Never touches a transfer in progress.
  const retryReads = useCallback(async () => {
    setRetrying(true)
    await Promise.allSettled([
      refetchFees(),
      refetchRelayerFee(),
      refetchBalance(),
      ...(validRecipient ? [refetchWrappedXX()] : [])
    ])
    setRetrying(false)
  }, [
    refetchFees,
    refetchRelayerFee,
    refetchBalance,
    refetchWrappedXX,
    validRecipient
  ])

  // Locking XX can't be undone, and the fee check runs on the last values
  // read. So no new transfer while those reads fail or are too old: a refresh
  // that is slow to fail never reaches the error state (the next block's
  // refresh restarts it), and nothing refreshes while blocks can't be read.
  // The clock ticks so that a stall shows without a refresh.
  const [now, setNow] = useState<number>(Date.now)
  useEffect(() => {
    if (startTransfer) return undefined
    const timer = setInterval(() => setNow(Date.now()), 15 * 1000)
    return () => clearInterval(timer)
  }, [startTransfer])
  const ethReadsFailing =
    ethError ||
    feeError ||
    relayerFeeError ||
    [ethUpdatedAt, feeUpdatedAt, relayerFeeUpdatedAt].some(
      updatedAt => updatedAt > 0 && now - updatedAt > ETH_READS_MAX_AGE_MS
    )

  // Check if transfer is allowed
  useEffect(() => {
    if (
      transferValue &&
      validAmount &&
      !valueError &&
      !feesError &&
      !xxFeeValue.isZero() &&
      !xxFeeProblem &&
      validRecipient &&
      !recipientError &&
      !loadingState &&
      !errorState &&
      !ethReadsFailing
    ) {
      setAllowTransfer(true)
    } else {
      setAllowTransfer(false)
    }
  }, [
    transferValue,
    validAmount,
    valueError,
    feesError,
    xxFeeValue,
    xxFeeProblem,
    validRecipient,
    recipientError,
    loadingState,
    errorState,
    ethReadsFailing
  ])

  // Reset input
  const resetInput = useCallback(() => {
    setInput(null)
    setTransferValue(BigInt(0))
    setError(undefined)
  }, [])

  // Reset
  const reset = useCallback(() => {
    resetInput()
    setRecipient('')
    setRecipientError(undefined)
    dispatch(actions.resetTxDetails(selectedAccount?.address))
  }, [selectedAccount, dispatch, resetInput])

  // // useQuery hook to get the latest bridge transfers
  // const { data: latestTransfers, isLoading: latestTransfersLoading } =
  //   useQuery<GetBridgeTransfers>(GET_BRIDGE_TRANSFERS, {
  //     variables: {
  //       account: address,
  //       limit: 10
  //     },
  //     skip: !address || fromNative?.txHash === undefined
  //   })

  // Restore transaction from local storage and set values if transfer ongoing
  // Otherwise, reset input and get recipient from eth wallet
  useEffect(() => {
    if (startTransfer && tx) {
      setRecipient(tx.destinationAddress)
      // Set transfer value passed as string to children components
      setTransferValue(BigInt(tx.amount))
      // Set input value to be displayed in the input field
      setInput(parseFloat(tx.amount) / 10 ** xxNetwork.gasToken.decimals)
    } else {
      resetInput()
      setRecipient(address || '')
    }
    return () => {
      console.log('[Cleaning up]')
      resetInput()
    }
  }, [startTransfer, address])

  // Do not leave recipient empty
  useEffect(() => {
    if (recipient === '' && address) {
      setRecipient(address)
    }
  }, [address, recipient])

  const handleClickTransfer = useCallback(() => {
    // Never lock an amount that doesn't fit, even if a click gets through
    if (!validAmount) return
    dispatch(
      actions.setTxDetails({
        key: selectedAccount?.address,
        details: {
          status: State[1],
          sourceAddress: selectedAccount?.address || '',
          destinationAddress: recipient,
          sourceId: BRIDGE_ID_XXNETWORK,
          destinationId: BRIDGE_ID_ETH_MAINNET,
          amount: transferValue.toString(),
          needApproval: false
        }
      })
    )
    // Scroll
    setTimeout(() => {
      const element = document.querySelector(`[data-id='status-stack']`)
      if (element instanceof HTMLElement) {
        element.scrollIntoView({
          behavior: 'auto',
          block: 'start',
          inline: 'start'
        })
      }
    }, 50)
  }, [recipient, selectedAccount, transferValue, validAmount])

  return (
    <Stack
      sx={{
        backgroundColor: 'background.dark',
        borderRadius: '18px'
      }}
    >
      {/* These reads only feed a new transfer. A transfer in progress reads
          what it needs itself, so the boxes must not cover its buttons. */}
      <ModalWrapper open={!!loadingState && !startTransfer} onClose={() => {}}>
        <Loading
          sx={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            backgroundColor: '#000',
            opacity: 0.8,
            zIndex: 1000,
            borderRadius: '10px',
            padding: '10%'
          }}
        >
          {loadingState}
        </Loading>
      </ModalWrapper>
      <ModalWrapper open={!!errorState && !startTransfer} onClose={() => {}}>
        <Stack
          direction="column"
          spacing="10px"
          justifyContent="center"
          alignItems="center"
          sx={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            backgroundColor: '#000',
            opacity: 0.8,
            zIndex: 1000,
            borderRadius: '10px',
            padding: '10%'
          }}
        >
          <Typography variant="h4" fontWeight="bold">
            Error
          </Typography>
          <Typography>{errorState}</Typography>
          {retrying ? (
            <CircularProgress size={24} />
          ) : (
            <StyledButton onClick={retryReads}>Retry</StyledButton>
          )}
        </Stack>
      </ModalWrapper>
      {noxx || !selectedAccount?.address ? (
        <Stack
          direction="column"
          padding={4}
          spacing={2}
          justifyContent="center"
        >
          {!hasExtensions && (
            <>
              <Typography variant="h5" sx={{ fontWeight: 'bold' }}>
                No xx wallet found
              </Typography>
              <Typography>
                Please install one of the following wallets and reload the page
                in order to connect your account and transfer native xx
              </Typography>
              <Stack direction="row" spacing={4} padding={1}>
                <Link
                  variant="h6"
                  href="https://polkadot.js.org/extension/"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {'polkadot{.js}'}
                </Link>
                <Link
                  variant="h6"
                  href="https://www.talisman.xyz/"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Talisman
                </Link>
                <Link
                  variant="h6"
                  href="https://www.subwallet.app/"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  SubWallet
                </Link>
              </Stack>
            </>
          )}
          {hasExtensions && (
            <StyledButton onClick={connectWallet}>
              Connect xx Wallet
            </StyledButton>
          )}
        </Stack>
      ) : (
        <>
          <Stack
            direction="column"
            justifyContent="center"
            padding={2}
            spacing={2}
          >
            <Stack direction="column" spacing={1}>
              <Typography sx={{ fontWeight: 'bold', fontSize: '20px' }}>
                Sender
              </Typography>
              <Typography
                sx={{
                  fontFamily: 'monospace',
                  backgroundColor: 'background.grey',
                  width: 'fit-content',
                  padding: '3px 5px',
                  borderRadius: '8px'
                }}
              >
                {isMobile ? (
                  <Tooltip placement="top" title={selectedAccount?.address}>
                    <Typography>
                      {shortenHash(selectedAccount?.address)}
                    </Typography>
                  </Tooltip>
                ) : (
                  selectedAccount?.address
                )}
              </Typography>
            </Stack>
            <Stack direction="row" spacing={1}>
              <Balance
                icon={xxNetwork.gasToken.symbol}
                balance={
                  <>
                    {formatBalance(xxBalance.toString(), 9, 4)}{' '}
                    {xxNetwork.gasToken.code}
                  </>
                }
                title="XX"
              />
              <Balance
                icon={ethereumMainnet.gasToken.symbol}
                // A dash until a read succeeds: 0 would misstate the balance
                balance={
                  <>
                    {ethData === undefined
                      ? '—'
                      : formatBalance(ethData.value, ethData.decimals, 4)}{' '}
                    {ethereumMainnet.gasToken.code}
                  </>
                }
                title="ETH"
              />
            </Stack>
          </Stack>
          <Divider />
          <Stack
            direction="column"
            spacing={2}
            padding={2}
            justifyContent="center"
          >
            <Stack
              flexDirection="row"
              justifyContent="space-between"
              alignItems="baseline"
            >
              <Typography
                sx={{
                  fontWeight: 'bold',
                  fontSize: '20px'
                }}
              >
                Recipient
              </Typography>
              <Typography sx={{ fontSize: '14px' }} alignSelf="baseline">
                Balance:{' '}
                <b>
                  {wrappedXXBalance === undefined
                    ? '—'
                    : formatValueToSuffix(wrappedXXBalance, 4, 4)}{' '}
                  {ethereumMainnet.token.code}
                </b>
              </Typography>
            </Stack>
            {!startTransfer ? (
              <TextField
                placeholder="0x..."
                variant="standard"
                value={recipient}
                error={!!recipientError}
                helperText={recipientError || 'Enter ETH address'}
                disabled={startTransfer}
                onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
                  validateRecipient(event.target.value)
                }}
                sx={{
                  width: '100%',
                  marginBottom: '1em',
                  input: {
                    color: 'text.primary',
                    '::placeholder': {
                      opacity: 0.7
                    }
                  }
                }}
              />
            ) : (
              <Typography
                sx={{
                  backgroundColor: 'background.grey',
                  width: 'fit-content',
                  padding: '3px 5px',
                  borderRadius: '8px'
                }}
              >
                {recipient}
              </Typography>
            )}
          </Stack>
          <Stack direction="row" padding={2} justifyContent="center">
            <CurrencyInputField
              disabled={startTransfer}
              code={xxNetwork.gasToken.code}
              balance={maxXXValue}
              value={input}
              setValue={setValue}
              error={valueError}
              // Until the xx fee is known, the max is the whole balance
              maxDisabled={xxFeeValue.isZero()}
            />
          </Stack>
          <Divider />
          {startTransfer && recipient ? (
            <Status sourceId={BRIDGE_ID_XXNETWORK} reset={reset} />
          ) : (
            <>
              <Stack sx={{ textAlign: 'left', paddingLeft: '10px' }}>
                <Stack direction="column" padding={2}>
                  <Typography
                    sx={{
                      fontWeight: 'bold'
                    }}
                  >
                    Estimated fees
                  </Typography>
                  <Typography sx={{ fontSize: '14px', color: 'text.primary' }}>
                    {fees === '0' &&
                      'Fill in valid amount and recipient to estimate fees'}
                  </Typography>
                </Stack>
                <Stack
                  direction="row"
                  justifyContent="space-between"
                  paddingLeft={1}
                  paddingRight={2}
                >
                  <Stack direction="column">
                    <Typography
                      sx={{ fontSize: '13px', color: 'text.primary' }}
                    >
                      {xxFee !== '0'
                        ? `~ ${xxFee} ${xxNetwork.gasToken.code}${usdSuffix(xxPrice, xxFee)}`
                        : estimatingXXFee && 'Estimating the XX fee...'}
                    </Typography>
                    {xxFeeProblem && (
                      <Typography
                        sx={{
                          color: 'error.light',
                          fontSize: '13px',
                          textAlign: 'left'
                        }}
                      >
                        {xxFeeProblem}
                      </Typography>
                    )}
                  </Stack>
                  <Stack direction="column">
                    <Typography
                      sx={{ fontSize: '13px', color: 'text.primary' }}
                    >
                      {fees !== '0' &&
                        `~ ${fees} ${ethereumMainnet.gasToken.code}${usdSuffix(ethPrice, fees)}`}
                    </Typography>
                    {feesError && (
                      <Typography
                        sx={{
                          color: 'error.light',
                          fontSize: '13px',
                          textAlign: 'left'
                        }}
                      >
                        {feesError}
                      </Typography>
                    )}
                  </Stack>
                </Stack>
              </Stack>
              {warning && (
                <Stack
                  direction="row"
                  padding={2}
                  justifyContent="center"
                  alignItems="center"
                >
                  <Typography
                    sx={{
                      color: 'error.main',
                      fontSize: '14px',
                      fontWeight: 'bold'
                    }}
                  >
                    Gas fees are currently high
                  </Typography>
                </Stack>
              )}
              <Stack direction="row" padding={2} justifyContent="center">
                <StyledButton
                  fullWidth
                  disabled={!allowTransfer || !validAmount}
                  onClick={handleClickTransfer}
                >
                  Transfer
                </StyledButton>
              </Stack>
              {ethReadsFailing && !errorState && (
                <Typography
                  sx={{ color: 'error.light', fontSize: '13px' }}
                  textAlign="center"
                  paddingBottom={2}
                >
                  Unable to reach Ethereum right now. Retrying...
                </Typography>
              )}
            </>
          )}
        </>
      )}
    </Stack>
  )
}

export default XXToETH
