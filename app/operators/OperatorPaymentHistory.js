import { ReceiptIcon } from '../components/Icons';
import { monthlyFee } from '../components/operatorRegistration';

const methods = { billstack: 'BillStack', flutterwave: 'Flutterwave', mynita: 'MyNITA', amanata: 'Amanata' };

export default function OperatorPaymentHistory({ registration }) {
  const payments = [...(registration.operator_payments || [])].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return <section className="an-card an-form-card" id="payments" aria-labelledby="owner-payments-title">
    <div className="an-card-heading">
      <span className="an-icon-tile"><ReceiptIcon size={21} /></span>
      <div><h2 id="owner-payments-title">Payment history</h2><p>Subscription payments for {registration.details.routerName}.</p></div>
    </div>
    {!payments.length ? <p>No payments have been started for this router.</p> : <div className="an-owner-payment-list">
      {payments.map(payment => {
        const mismatch = payment.status === 'pending' && payment.operator_billstack_transfers?.some(entry => entry.disposition === 'amount_mismatch');
        const status = payment.status === 'paid' ? (registration.verified_at ? 'Confirmed' : 'Paid · waiting for router')
          : payment.status === 'rejected' ? 'Declined or closed' : mismatch ? 'Amount needs review' : payment.provider_failed_at ? 'Attempt failed' : 'Awaiting payment confirmation';
        return <article className="an-owner-payment" key={payment.id}>
          <div><strong>{monthlyFee(registration.country, payment.amount)} · {methods[payment.method] || payment.method}</strong>
            <p>{new Date(payment.created_at).toLocaleDateString()} · {payment.reference}</p>
            {payment.transfer_reference && <p>Transfer reference {payment.transfer_reference}</p>}
            {payment.settled_at && <p>Confirmed {new Date(payment.settled_at).toLocaleString()}</p>}
          </div>
          <span className={`an-owner-status${payment.status === 'paid' ? ' an-owner-status-good' : ''}`}>{status}</span>
        </article>;
      })}
    </div>}
  </section>;
}
