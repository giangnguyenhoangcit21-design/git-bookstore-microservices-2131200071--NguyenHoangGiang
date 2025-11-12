import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import axios from 'axios';
import db from './db.js';
import { connectToBroker, publishMessage } from './broker.js';

const app = express();
app.use(express.json());

// RabbitMQ
connectToBroker().catch(err => console.error('Broker init error', err));

// Create order
app.post('/', async (req, res) => {
  try {
    // 1. Validate request body
    const { productId, quantity } = req.body;
    if (!productId || typeof quantity !== 'number' || quantity <= 0) {
      return res.status(400).json({ error: 'productId (number) and a positive quantity (number) are required' });
    }

    // 2. Call product service to verify product and get details
    let product;
    const productServiceUrl = process.env.PRODUCT_SERVICE_URL;
    
    try {
      // Use axios to GET product details
      const response = await axios.get(`${productServiceUrl}/${productId}`, { timeout: 5000 });
      product = response.data;
      
      // Also verify stock while we have the product details
      if (!product.stock || product.stock < quantity) {
        return res.status(400).json({ error: 'Insufficient stock' });
      }
    } catch (err) {
      // Handle timeouts and errors
      if (err.code === 'ECONNABORTED') { // Timeout
        console.error('Product service timeout:', err.message);
        return res.status(504).json({ error: 'Product service timeout' });
      }
      if (err.response && err.response.status === 404) {
        // Product service returned 404
        return res.status(400).json({ error: 'Product not found' });
      }
      // Other error (e.g., service down)
      console.error('Product service error:', err.message);
      return res.status(503).json({ error: 'Product service is unavailable' });
    }

    // 3. Insert order into database
    const status = 'PENDING';
    const insertResult = await db.query(
      'INSERT INTO orders (product_id, quantity, status) VALUES ($1, $2, $3) RETURNING *',
      [productId, quantity, status]
    );
    const newOrder = insertResult.rows[0];

    // 4. Publish order.created event to message broker
    const eventMessage = {
      orderId: newOrder.id,
      product: product, // Include product details
      quantity: newOrder.quantity
    };
    await publishMessage('order.created', JSON.stringify(eventMessage));

    // 5. Return success response with order details
    res.status(201).json(newOrder);

  } catch (err) {
    // General error handler (e.g., database insertion failed)
    console.error('Create order error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// List orders
app.get('/', async (_req, res) => {
  const r = await db.query('SELECT * FROM orders ORDER BY id DESC');
  res.json(r.rows);
});

// Get order by id
app.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const r = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
  if (r.rows.length === 0) return res.status(404).json({ error: 'Order not found' });
  res.json(r.rows[0]);
});

const PORT = 8003;
app.listen(PORT, () => console.log(`Order Service running on ${PORT}`));