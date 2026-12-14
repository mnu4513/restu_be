// Fills an empty database with sample menu items and test accounts.
//   npm run seed              (local databases only)
//   npm run seed -- --force   (any database; still never overwrites existing data)
//   npm run seed -- --add-missing   (also add catalogue items whose name isn't on the menu yet)
require("dotenv").config();
const mongoose = require("mongoose");
const User = require("../models/User");
const Menu = require("../models/Menu");

const uri = process.env.MONGO_URI || "";
if (!/localhost|127\.0\.0\.1/.test(uri) && !process.argv.includes("--force")) {
  console.error("Refusing to seed a non-local database. Pass --force if you really mean it.");
  process.exit(1);
}

const img = (id) => `https://images.unsplash.com/photo-${id}?w=1000&q=80&auto=format&fit=crop`;

const users = [
  { name: "Restaurant Admin", email: "admin@mail.com", number: 9000000001, password: "password", role: "admin" },
  { name: "Ravi Kumar", email: "rider@mail.com", number: 9000000002, password: "password", role: "delivery" },
  { name: "Aarav Sharma", email: "guest@mail.com", number: 9000000003, password: "password", role: "user" },
];

const food = (o) => ({ category: "food", isVeg: true, prepTime: 20, ...o });
const store = (o) => ({ category: "store", isVeg: true, ...o });

const menu = [
  food({ name: "Kitchen Thali", subCategory: "main", price: 380, discount: 0, isFeatured: true, prepTime: 25,
    description: "Our daily thali: two seasonal curries, dal makhani, jeera rice, raita, salad and two butter rotis. Changes with the market.",
    thumbnail: img("1585937421612-70a008356fbe") }),
  food({ name: "Paneer Butter Masala", subCategory: "main", price: 320, discount: 10, isFeatured: true,
    description: "Hand-pressed paneer simmered in a slow-cooked tomato and cashew gravy, finished with cream and kasuri methi.",
    thumbnail: img("1631452180519-c014fe946bc7"), images: [img("1596797038530-2c107229654b")] }),
  food({ name: "Chicken Dum Biryani", subCategory: "main", price: 390, isVeg: false, isFeatured: true, prepTime: 35,
    description: "Aged basmati and marinated chicken layered with saffron, fried onions and mint, sealed and cooked on dum.",
    thumbnail: img("1563379091339-03b21ab4a4f8") }),
  food({ name: "Wood-fired Margherita", subCategory: "main", price: 420, discount: 15,
    description: "San Marzano tomato, fior di latte and fresh basil on a 48-hour fermented sourdough base. 10 inch.",
    thumbnail: img("1574071318508-1cdbab80d002"), images: [img("1513104890138-7c749659a591")] }),
  food({ name: "Farmhouse Pizza", subCategory: "main", price: 480, isFeatured: true,
    description: "Roasted peppers, mushrooms, red onion, olives and jalapeños on house tomato sauce with mozzarella. 10 inch.",
    thumbnail: img("1565299624946-b28f40a0ae38"), images: [img("1574071318508-1cdbab80d002"), img("1513104890138-7c749659a591")] }),
  food({ name: "Mumbai Pav Bhaji", subCategory: "main", price: 220,
    description: "Buttery spiced vegetable mash with toasted pav, chopped onion and a squeeze of lime, the way it's done on Juhu beach.",
    thumbnail: img("1606491956689-2ea866880c84") }),
  food({ name: "Double Smash Burger", subCategory: "main", price: 340, isVeg: false,
    description: "Two smashed chicken patties, aged cheddar, pickles and house sauce in a toasted brioche bun.",
    thumbnail: img("1568901346375-23c9450c58cd"), images: [img("1550547660-d9450f859349")] }),
  food({ name: "Garden Crunch Burger", subCategory: "main", price: 260,
    description: "Crisp potato and pea patty, lettuce, tomato, cheese and chipotle mayo in a sesame bun.",
    thumbnail: img("1571091718767-18b5b1457add") }),
  food({ name: "Harvest Buddha Bowl", subCategory: "main", price: 310, prepTime: 15,
    description: "Quinoa, roasted chickpeas, avocado, pickled cabbage, greens and a tahini-lemon dressing.",
    thumbnail: img("1512621776951-a57141f2eefd") }),
  food({ name: "Chicken Tikka Skewers", subCategory: "starter", price: 340, isVeg: false, isFeatured: true,
    description: "Charcoal-grilled chicken in a yoghurt, Kashmiri chilli and garam masala marinade, with mint chutney.",
    thumbnail: img("1599487488170-d11ec9c172f0") }),
  food({ name: "Grill Platter for Two", subCategory: "starter", price: 640, discount: 10, isVeg: false, prepTime: 30,
    description: "A sharing board of seekh kebab, tikka, grilled vegetables and three house dips.",
    thumbnail: img("1555939594-58d7cb561ad1") }),
  food({ name: "Southern Fried Chicken", subCategory: "starter", price: 320, isVeg: false,
    description: "Buttermilk-brined chicken, double-dredged and fried crisp. Served with honey chilli dip.",
    thumbnail: img("1626082927389-6cd097cdc6ec") }),
  food({ name: "Mediterranean Salad", subCategory: "starter", price: 260, prepTime: 10,
    description: "Mixed greens, cucumber, cherry tomato, olives, feta and toasted seeds with an oregano vinaigrette.",
    thumbnail: img("1540189549336-e6e99c3679fe") }),
  food({ name: "Punjabi Samosa (2 pcs)", subCategory: "snack", price: 90, prepTime: 10,
    description: "Flaky pastry filled with spiced potato and peas, with tamarind and mint chutneys.",
    thumbnail: img("1601050690597-df0568f70950") }),
  food({ name: "Grilled Club Sandwich", subCategory: "snack", price: 190, prepTime: 12,
    description: "Triple-decker with paneer tikka, cheese, slaw and tomato, grilled golden and served with ketchup.",
    thumbnail: img("1528735602780-2552fd46c7af") }),
  food({ name: "Raspberry Cream Gâteau", subCategory: "dessert", price: 220, isFeatured: true, prepTime: 5,
    description: "Layers of vanilla sponge, raspberry compote and whipped mascarpone cream. One generous slice.",
    thumbnail: img("1565958011703-44f9829ba187") }),
  food({ name: "Strawberry Panna Cotta", subCategory: "dessert", price: 210, prepTime: 5,
    description: "Silky vanilla bean panna cotta topped with macerated strawberries.",
    thumbnail: img("1488477181946-6428a0291777") }),
  food({ name: "Buttermilk Pancakes", subCategory: "dessert", price: 240, prepTime: 15,
    description: "A stack of three fluffy pancakes with banana, maple syrup and salted butter.",
    thumbnail: img("1567620905732-2d1ec7ab7445") }),
  food({ name: "Glazed Doughnuts (2 pcs)", subCategory: "sweet", price: 140, prepTime: 5,
    description: "Brioche doughnuts with chocolate and vanilla glaze and rainbow sprinkles.",
    thumbnail: img("1551024601-bec78aea704b") }),
  food({ name: "Strawberry Basil Lemonade", subCategory: "beverage", price: 150, prepTime: 5,
    description: "Fresh lemon, muddled strawberries and basil, lightly sweetened and topped with soda.",
    thumbnail: img("1497534446932-c925b458314e") }),
  food({ name: "Cold Brew Iced Latte", subCategory: "beverage", price: 170, prepTime: 5,
    description: "18-hour cold brew from Chikmagalur beans, poured over ice and milk.",
    thumbnail: img("1461023058943-07fcbe16d735") }),
  food({ name: "Fresh Orange Juice", subCategory: "beverage", price: 130, prepTime: 5,
    description: "Pressed to order from Nagpur oranges. No added sugar.",
    thumbnail: img("1600271886742-f049cd451bba") }),
  food({ name: "Signature Mocktail Trio", subCategory: "beverage", price: 260, isAvailable: false, prepTime: 8,
    description: "Three of the bar's alcohol-free signatures: kokum fizz, cucumber cooler and passionfruit spritz.",
    thumbnail: img("1544145945-f90425340c7e") }),

  store({ name: "Aged Basmati Rice", subCategory: "grocery", unit: "5 kg", price: 749, discount: 12, isFeatured: true,
    description: "Extra-long grain basmati aged for two years for a fluffier, more fragrant cook.",
    thumbnail: img("1586201375761-83865001e31c") }),
  store({ name: "Cold-pressed Olive Oil", subCategory: "grocery", unit: "1 L", price: 999, discount: 10, isFeatured: true,
    description: "Extra virgin olive oil from a single estate. Grassy and peppery, best for dressings and finishing.",
    thumbnail: img("1474979266404-7eaacbcd87c5") }),
  store({ name: "House Sourdough Loaf", subCategory: "grocery", unit: "600 g", price: 220,
    description: "Baked every morning in our kitchen with a 10-year-old starter. Crisp crust, open crumb.",
    thumbnail: img("1509440159596-0249088772ff"), images: [img("1608198093002-ad4e005484ec")] }),
  store({ name: "Farm Fresh Milk", subCategory: "grocery", unit: "1 L", price: 72,
    description: "Full-cream milk from a single herd, delivered within 24 hours of milking.",
    thumbnail: img("1550583724-b2692b85b150") }),
  store({ name: "Seasonal Fruit Box", subCategory: "grocery", unit: "approx. 3 kg", price: 549, isFeatured: true,
    description: "A hand-picked box of the week's best fruit: citrus, papaya, pineapple, grapes and more.",
    thumbnail: img("1610832958506-aa56368176cf") }),
  store({ name: "Sweet Kiran Watermelon", subCategory: "grocery", unit: "1 pc, 2–3 kg", price: 110,
    description: "Small, seedless and very sweet. Chilled before dispatch.",
    thumbnail: img("1587049352846-4a222e784d38") }),
  store({ name: "Single-origin Coffee Beans", subCategory: "grocery", unit: "250 g", price: 599,
    description: "Medium roast from Baba Budangiri. Notes of cocoa, jaggery and orange peel. Whole bean.",
    thumbnail: img("1559056199-641a0ac8b55e") }),
  store({ name: "Bikano Navratan Mixture", subCategory: "grocery", unit: "1 kg", price: 285, discount: 15,
    description: "Classic Bikaneri namkeen mixture with nuts, sev and crunchy lentils.",
    thumbnail: "https://res.cloudinary.com/dyjpzvstq/image/upload/v1789580232/a62slmsnkvpqvcsg2tq6.jpg" }),
  store({ name: "Daily Hydrating Moisturiser", subCategory: "personal_care", unit: "50 ml", price: 449,
    description: "Lightweight, fragrance-free moisturiser with niacinamide and ceramides for everyday use.",
    thumbnail: img("1556228578-8c89e6adf883") }),
];

(async () => {
  await mongoose.connect(uri);
  for (const u of users) {
    if (await User.exists({ email: u.email })) {
      console.log(`· ${u.email} already exists`);
      continue;
    }
    await User.create(u);
    console.log(`+ ${u.role.padEnd(8)} ${u.email} / ${u.password}`);
  }
  if (await Menu.estimatedDocumentCount()) {
    if (!process.argv.includes("--add-missing")) {
      console.log("· Menu already has items, left as is (pass --add-missing to add the rest of the catalogue)");
    } else {
      const have = new Set((await Menu.find({}, "name").lean()).map((m) => m.name.trim().toLowerCase()));
      const missing = menu.filter((m) => !have.has(m.name.toLowerCase()));
      for (const m of missing) await Menu.create(m);
      console.log(`+ ${missing.length} menu items added, ${menu.length - missing.length} already there`);
    }
  } else {
    for (const m of menu) await Menu.create(m);
    console.log(`+ ${menu.length} menu items`);
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
