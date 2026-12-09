import React from 'react'
import { Link, Stack, Typography } from '@mui/material'
import { useAccount } from 'wagmi'
import StyledButton from '@/components/custom/StyledButton'
import { ETH_EXPLORER_URL, SUPPORT_EMAIL, XX_EXPLORER_URL } from '@/consts'
import { useAppDispatch, useAppSelector } from '@/plugins/redux/hooks'
import { getStateFromAddress } from '@/plugins/redux/selectors'
import { actions } from '@/plugins/redux/reducers'
import { RootState } from '@/plugins/redux/types'
import useAccounts from '@/plugins/substrate/hooks/useAccounts'

const MAX_ERROR_LENGTH = 140

interface FallbackProps {
  fromXX: boolean
  error: Error
  retry: () => void
}

// Shown in place of the form. It names support and lists the saved
// transfer's links, and offers to clear the transfer only when nothing of it
// is on chain yet: clearing a transfer in flight would hide it for good.
const FormErrorFallback: React.FC<FallbackProps> = ({
  fromXX,
  error,
  retry
}) => {
  const { address } = useAccount()
  const { selectedAccount } = useAccounts()
  const key = fromXX ? selectedAccount?.address : address
  const saved = useAppSelector(
    (state: RootState) => key && getStateFromAddress(state, key)
  )
  const dispatch = useAppDispatch()

  const links = saved
    ? [
        {
          label: 'Approval transaction in Etherscan',
          hash: saved.toNative.approval.txHash,
          url: `${ETH_EXPLORER_URL}/tx/`
        },
        {
          label: 'Deposit transaction in Etherscan',
          hash: saved.toNative.deposit.txHash,
          url: `${ETH_EXPLORER_URL}/tx/`
        },
        {
          label: 'XX transfer in xx Explorer',
          hash: saved.fromNative.nativeTransfer.extrinsicHash,
          url: `${XX_EXPLORER_URL}/extrinsics/`
        },
        {
          label: 'Fee payment in Etherscan',
          hash: saved.fromNative.feePayment.txHash,
          url: `${ETH_EXPLORER_URL}/tx/`
        },
        fromXX
          ? {
              label: 'Bridge transaction in Etherscan',
              hash: saved.bridgeTxHash,
              url: `${ETH_EXPLORER_URL}/tx/`
            }
          : {
              label: 'Bridge transaction in xx Explorer',
              hash: saved.bridgeTxHash,
              url: `${XX_EXPLORER_URL}/extrinsics/`
            }
      ].filter(link => link.hash)
    : []
  const nonce = saved ? saved.fromNative.nativeTransfer.nonce : 0
  const canClear = !!saved && links.length === 0 && !nonce

  const message = (error.message || String(error)).split('\n')[0]
  const shownMessage =
    message.length > MAX_ERROR_LENGTH
      ? `${message.slice(0, MAX_ERROR_LENGTH - 1)}…`
      : message

  return (
    <Stack spacing={2} padding={3} alignItems="center" textAlign="center">
      <Typography variant="h6" fontWeight="bold">
        The bridge form stopped with an error
      </Typography>
      <Typography variant="body2">
        Press Try Again. If the error comes back, email{' '}
        <Link href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</Link>
        {links.length > 0 || nonce ? ' and include the details below.' : '.'}
      </Typography>
      <Typography variant="caption" sx={{ wordBreak: 'break-word' }}>
        Error: {shownMessage}
      </Typography>
      {links.map(link => (
        <Link
          key={link.label}
          variant="body2"
          href={`${link.url}${link.hash}`}
          rel="noopener noreferrer"
          target="_blank"
        >
          {link.label}
        </Link>
      ))}
      {nonce > 0 && (
        <Typography variant="body2">Bridge transfer nonce: {nonce}</Typography>
      )}
      {saved && !canClear && (
        <Typography variant="body2">
          This transfer already has a transaction on chain, so it is kept.
        </Typography>
      )}
      <Stack direction="row" spacing={2}>
        <StyledButton onClick={retry}>Try Again</StyledButton>
        {canClear && (
          <StyledButton
            onClick={() => {
              dispatch(actions.resetKey(key))
              retry()
            }}
          >
            Clear Saved Transfer
          </StyledButton>
        )}
      </Stack>
    </Stack>
  )
}

interface BoundaryProps {
  fromXX: boolean
  children: React.ReactNode
}

interface BoundaryState {
  error?: Error
}

// Without this, an error in either form unmounts the whole app and leaves a
// blank page, and saved state can repeat it on every load. Only the form is
// wrapped, so the top bar, the direction switch and the support note stay.
class FormErrorBoundary extends React.Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props)
    this.state = {}
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Bridge form error:', error, info.componentStack)
  }

  render() {
    const { error } = this.state
    const { fromXX, children } = this.props
    if (error) {
      return (
        <FormErrorFallback
          fromXX={fromXX}
          error={error}
          retry={() => this.setState({ error: undefined })}
        />
      )
    }
    return children
  }
}

export default FormErrorBoundary
