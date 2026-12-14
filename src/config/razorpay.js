import Razorpay from 'razorpay';
import env from './env.js';

let razorpayClient = null;

export function isRazorpayConfigured() {
  return Boolean(env.razorpay.keyId && env.razorpay.keySecret);
}

export function getRazorpayClient() {
  if (!isRazorpayConfigured()) {
    return null;
  }

  if (!razorpayClient) {
    razorpayClient = new Razorpay({
      key_id: env.razorpay.keyId,
      key_secret: env.razorpay.keySecret,
    });
  }

  return razorpayClient;
}
