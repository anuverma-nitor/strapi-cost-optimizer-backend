const axios = require('axios');

const STRAPI_URL = 'http://localhost:1337';

async function checkContentTypes() {
    try {
        console.log('Logging in...');
        const loginRes = await axios.post(`${STRAPI_URL}/admin/login`, {
            email: "anu.verma@nitorinfotech.com",
            password: "Anu@@123##",
        });
        const token = loginRes.data.data.token;
        console.log('Got token.');

        console.log('\nFetching content types...');
        const res = await axios.get(`${STRAPI_URL}/api/content-type-builder/content-types`, {
            headers: { Authorization: `Bearer ${token}` }
        });

        const types = res.data.data.filter(t => t.uid.includes('api::'));

        console.log(`\nFound ${types.length} user content types:`);
        types.forEach(t => {
            console.log(`- ${t.uid}`);
            console.log(`  Draft & Publish: ${t.schema.options?.draftAndPublish}`);
            // Check if there is even a publishedAt attribute directly (though usually implicit)
            // console.log('  Attributes:', Object.keys(t.schema.attributes));
        });

    } catch (error) {
        console.error('Test failed:', error.message);
        if (error.response) {
            console.error('Response status:', error.response.status);
            console.error('Response data:', JSON.stringify(error.response.data, null, 2));
        }
    }
}

checkContentTypes();
